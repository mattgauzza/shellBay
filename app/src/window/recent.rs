//! The latest chats people had with their agents, from the agents' own files. Nothing is changed there.
use crate::{base::{asked::{files_under, request, typed}, home::{Homes, homes}, logs::queued, project::project_of, text::{clean_line, is_chat_id}, types::Agent, win}, re};
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, fs::{self, File}, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, time::UNIX_EPOCH};

const HEAD: u64 = 256 << 10;
const TAIL: u64 = 64 << 10;

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    agent: Agent, pub chat_id: String, cwd: String, title: String, pub at: i64, asked: String, project: String, project_root: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    elsewhere: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

fn s(v: &Value) -> &str { v.as_str().unwrap_or("") }
fn first_text(v: &Value) -> &str { v.as_str().or_else(|| v.as_array()?.iter().find_map(|c| c["text"].as_str())).unwrap_or("") }
/// A title made from a request, unless a tool or command put it there.
fn as_title(text: &str) -> Option<String> { (!re!(r"^\s*(<|#|\[|$)").is_match(text).unwrap_or(true)).then(|| text.to_owned()) }
fn last(texts: impl DoubleEndedIterator<Item = String>) -> String { texts.rev().find(|t| !t.is_empty()).unwrap_or_default() }

/// The start and end of a file, as parsed lines. Chats can be very large, so the middle is not read.
fn ends(file: &Path) -> Option<Vec<Value>> {
    let mut f = File::open(file).ok()?;
    let (size, mut b) = (f.metadata().ok()?.len(), vec![]);
    f.by_ref().take(if size <= HEAD + TAIL { size } else { HEAD }).read_to_end(&mut b).ok()?;
    if size > HEAD + TAIL { b.push(b'\n'); f.seek(SeekFrom::Start(size - TAIL)).ok()?; f.read_to_end(&mut b).ok()?; }
    Some(b.split(|c| *c == b'\n').filter_map(|l| serde_json::from_slice(l).ok()).collect())
}

type Found = Option<(String, String, String, String)>; // chat, folder, title, latest request
fn claude(file: &Path) -> Found {
    let lines = ends(file)?;
    let said: Vec<&Value> = lines.iter().filter(|m| m["type"] == "user" && m["isMeta"] != true && m["isSidechain"] != true).collect();
    if said.is_empty() || lines.iter().any(|m| s(&m["entrypoint"]).starts_with("sdk")) { return None } // started by a script
    let named = |kind: &str, name: &str| lines.iter().rev().filter(|m| m["type"] == kind).map(|m| s(&m[name])).find(|t| !t.is_empty()).map(str::to_owned);
    let title = named("custom-title", "customTitle").or_else(|| named("ai-title", "aiTitle")).or_else(|| said.iter().find_map(|m| as_title(first_text(&m["message"]["content"]))))?;
    let asked = last(lines.iter().map(|m| { let q = queued(m); if !q.is_empty() { request(&q) } else if said.iter().any(|x| std::ptr::eq(*x, m)) { request(first_text(&m["message"]["content"])) } else { String::new() } }));
    Some((file.file_stem()?.to_str()?.into(), lines.iter().find_map(|m| m["cwd"].as_str())?.into(), title, asked))
}
fn codex(file: &Path, names: &HashMap<String, String>) -> Found {
    let lines = ends(file)?;
    let meta = &lines.iter().find(|m| m["type"] == "session_meta")?["payload"];
    if !meta["source"].is_string() || meta["source"] == "exec" { return None }
    let chat = s(&meta["id"]);
    let typed_in = |m: &&Value| m["payload"]["type"] == "user_message";
    let title = names.get(chat).cloned().or_else(|| lines.iter().filter(typed_in).find_map(|m| as_title(s(&m["payload"]["message"]))))?;
    let asked = last(lines.iter().map(|m| { let p = &m["payload"]; if typed_in(&m) { request(s(&p["message"])) } else if p["type"] == "message" && p["role"] == "user" { request(first_text(&p["content"])) } else { String::new() } }));
    Some((chat.into(), s(&meta["cwd"]).into(), title, asked))
}
fn copilot(file: &Path) -> Found {
    let dir = file.parent()?;
    let yaml = fs::read_to_string(dir.join("workspace.yaml")).ok()?;
    let value = |k: &str| yaml.lines().find_map(|l| l.strip_prefix(k)?.strip_prefix(':')).map(|v| { let v = v.trim(); ['"', '\''].iter().find_map(|q| v.strip_prefix(*q)?.strip_suffix(*q)).unwrap_or(v).to_owned() });
    let (cwd, title) = (value("cwd")?, value("name").filter(|t| !t.is_empty())?);
    // Copilot does not mark chats started by scripts. Those have the whole request as their name, or run in the Windows folder.
    let windows = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()).to_lowercase();
    if title.chars().count() > 60 || cwd.to_lowercase().starts_with(&windows) { return None }
    let asked = last(ends(file)?.iter().filter(|m| m["type"] == "user.message").map(|m| request(&typed(s(&m["data"]["content"])))));
    Some((dir.file_name()?.to_str()?.into(), cwd, title, asked))
}

/// Files with the time each was last written to, the latest first.
fn dated(files: Vec<PathBuf>) -> Vec<(PathBuf, i64)> {
    let mut out: Vec<_> = files.into_iter().filter_map(|f| { let t = fs::metadata(&f).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?; Some((f, t.as_millis() as i64)) }).collect();
    out.sort_by_key(|f| std::cmp::Reverse(f.1));
    out
}
fn chats(agent: Agent, files: Vec<PathBuf>, most: usize, read: impl Fn(&Path) -> Found) -> Vec<Chat> {
    dated(files).into_iter().take(300).filter_map(|(f, at)| {
        let (chat_id, cwd, title, asked) = read(&f)?;
        let (title, dir) = (clean_line(&title, 80), Path::new(&cwd));
        if title.is_empty() || !dir.is_absolute() || !dir.is_dir() { return None }
        let (project, project_root) = project_of(dir);
        Some(Chat { agent, chat_id, cwd, title, at, asked, project, project_root, ..Chat::default() })
    }).take(most).collect()
}
fn dirs(d: &Path) -> Vec<PathBuf> { fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect() }

fn has_id(n: &str) -> bool { re!(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}").is_match(n).unwrap_or(false) }
/// Every chat of one agent, as files.
fn logs(agent: Agent, at: &Homes) -> Vec<PathBuf> {
    let log = |n: &str| n.ends_with(".jsonl") && has_id(n);
    let name = |p: &Path| p.file_name().unwrap_or_default().to_string_lossy().into_owned();
    match agent {
        Agent::Claude => dirs(&at.claude.join("projects")).iter().flat_map(|d| dirs(d)).filter(|f| log(&name(f))).collect(),
        Agent::Codex => { let mut files = vec![]; files_under(&at.codex.join("sessions"), &log, &mut files); files }
        Agent::Copilot => dirs(&at.copilot.join("session-state")).iter().filter(|d| has_id(&name(d))).map(|d| d.join("events.jsonl")).collect(),
        _ => vec![],
    }
}
fn names(at: &Homes) -> HashMap<String, String> {
    fs::read_to_string(at.codex.join("session_index.jsonl")).unwrap_or_default().lines().filter_map(|l| { let m: Value = serde_json::from_str(l).ok()?; Some((m["id"].as_str()?.to_owned(), m["thread_name"].as_str()?.to_owned())) }).collect()
}
fn read(agent: Agent, files: Vec<PathBuf>, most: usize, at: &Homes) -> Vec<Chat> {
    let names = if agent == Agent::Codex { names(at) } else { HashMap::new() };
    chats(agent, files, most, |f| match agent { Agent::Claude => claude(f), Agent::Codex => codex(f, &names), _ => copilot(f) })
}

pub fn recent(most: usize) -> Vec<Chat> { recent_in(most, &homes()) }
/// One chat, if its file is still there.
pub fn find(agent: Agent, chat: &str, at: &Homes) -> Option<Chat> {
    if !is_chat_id(chat) { return None }
    read(agent, logs(agent, at).into_iter().filter(|f| f.to_string_lossy().contains(chat)).collect(), 1, at).pop()
}
/// Chats that were written to since a moment, the latest first, with their folder.
pub fn since(agent: Agent, from: i64, at: &Homes) -> Vec<(String, String, i64)> {
    let files = dated(logs(agent, at)).into_iter().take_while(|f| f.1 >= from).take(40).map(|f| f.0).collect();
    read(agent, files, 40, at).into_iter().map(|c| (c.chat_id, c.cwd, c.at)).collect()
}
fn recent_in(most: usize, at: &Homes) -> Vec<Chat> {
    let mut all = std::thread::scope(|s| {
        [Agent::Claude, Agent::Codex, Agent::Copilot].map(|a| s.spawn(move || read(a, logs(a, at), most, at))).into_iter().flat_map(|t| t.join().unwrap_or_default()).collect::<Vec<_>>()
    });
    all.sort_by_key(|c| std::cmp::Reverse(c.at));
    all.truncate(most);
    let open = running(at);
    for c in &mut all { if let Some(r) = open.get(&c.chat_id) { c.elsewhere = Some(r.state); c.name = Some(r.name.clone()) } }
    all
}

/// One running Claude, and what it calls its session.
pub struct Running { pub pid: u32, pub name: String, pub state: &'static str }
/// One entry in the list Claude keeps of its open sessions. It can be left over from one that was cut off.
pub struct Listed { pub pid: u32, pub began: u64, pub chat: String, pub name: String, pub state: &'static str, /** In a terminal, and not in another program. */ pub by_hand: bool, /** When it last said something. */ pub at: i64 }
impl Listed {
    /// A leftover can name a process number that something else uses now.
    pub fn runs(&self) -> bool { win::started(self.pid).is_some_and(|b| self.began == 0 || b.abs_diff(self.began) <= 50_000_000) }
}
pub fn listed(at: &Homes) -> Vec<Listed> {
    dirs(&at.claude.join("sessions")).iter().filter_map(|f| {
        let m: Value = serde_json::from_str(&fs::read_to_string(f).ok()?).ok()?;
        let noted = &m["procStart"];
        let chat = Some(s(&m["sessionId"])).filter(|c| is_chat_id(c))?.to_owned();
        Some(Listed {
            pid: m["pid"].as_u64()? as u32, began: noted.as_u64().or_else(|| noted.as_str()?.parse().ok()).unwrap_or(0), chat, name: clean_line(s(&m["name"]), 200),
            state: if m["status"] == "idle" { "open" } else { "working" }, by_hand: m["entrypoint"].as_str().is_none_or(|e| e == "cli"), at: m["updatedAt"].as_i64().or(m["startedAt"].as_i64()).unwrap_or(0),
        })
    }).collect()
}
/// Chats that a running Claude has open. The keeper checks again before one is taken over.
pub fn running(at: &Homes) -> HashMap<String, Running> { listed(at).into_iter().filter(Listed::runs).map(|l| (l.chat, Running { pid: l.pid, name: l.name, state: l.state })).collect() }
/// Claude still has the file of this chat.
pub fn has_claude(chat: &str) -> bool { is_chat_id(chat) && dirs(&homes().claude.join("projects")).iter().any(|d| d.join(format!("{chat}.jsonl")).exists()) }
pub fn elsewhere() -> HashMap<String, &'static str> { running(&homes()).into_iter().map(|(id, r)| (id, r.state)).collect() }

#[test]
fn recent_chats_leave_out_scripts() {
    let dir = std::env::temp_dir().join(format!("shellbay-test-recent-{}", std::process::id()));
    let (p, id) = (dir.join("projects").join("p"), |n: u32| format!("11111111-2222-4333-8444-{n:012}"));
    fs::create_dir_all(&p).unwrap();
    let cwd = serde_json::to_string(&dir.display().to_string()).unwrap();
    let chat = |n, more: &str, text: &str| fs::write(p.join(format!("{}.jsonl", id(n))), format!("{{\"type\":\"user\",\"cwd\":{cwd}{more},\"message\":{{\"content\":\"{text}\"}}}}\n{{\"type\":\"user\",\"message\":{{\"content\":\"And the tax\"}}}}\n")).unwrap();
    chat(1, "", "Fix the cart");
    chat(2, ",\"entrypoint\":\"sdk-cli\"", "A script");
    let got = recent_in(10, &Homes { claude: dir.clone(), codex: dir.join("x"), copilot: dir.join("x") });
    assert_eq!(got.iter().map(|c| (c.chat_id.clone(), c.title.as_str(), c.asked.as_str())).collect::<Vec<_>>(), [(id(1), "Fix the cart", "And the tax")]);
    fs::remove_dir_all(dir).unwrap();
}
