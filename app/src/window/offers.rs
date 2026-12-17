//! What can be put into a message: the commands and skills an agent has, and the files of its folder. Also copies of a chat up to one of its messages.
use super::files;
use crate::{base::{home::{Homes, NO_WINDOW, home, homes, write_whole}, logs::{log_of, time}, types::Agent}, re};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::{HashMap, HashSet}, env, fs::{self, File}, io::{BufRead, BufReader, Read, Write}, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Mutex, mpsc}, time::{Duration, Instant}};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Offer { name: String, about: String, /** What it wants after its name. */ hint: String }
const WAIT: Duration = Duration::from_secs(25);
const LONGEST: usize = 400;
fn offer(name: &Value, about: &Value, hint: &Value) -> Option<Offer> {
    let t = |v: &Value| v.as_str().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ").chars().take(LONGEST).collect::<String>();
    // it becomes part of what is typed, so nothing but a plain name
    Some(Offer { name: t(name), about: t(about), hint: t(hint) }).filter(|o| re!(r"^[\w][\w:.-]*$").is_match(&o.name).unwrap_or(false))
}

/// The program of an agent, from PATH only: the folder it is asked about could have one of the same name.
fn program(name: &str) -> Option<PathBuf> {
    env::split_paths(&env::var_os("PATH")?).filter(|d| d.is_absolute()).flat_map(|d| ["exe", "cmd"].map(|e| d.join(format!("{name}.{e}")))).find(|f| f.is_file())
}
fn start(name: &str, args: &[&str], at: &Path, account: Option<&Path>) -> Option<Child> {
    let mut c = Command::new(program(name)?);
    c.args(args).current_dir(at).env("NoDefaultCurrentDirectoryInExePath", "1").env_remove("CLAUDECODE").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).creation_flags(NO_WINDOW);
    if let Some(a) = account { c.env("CLAUDE_CONFIG_DIR", a); }
    c.spawn().ok()
}
/// Talks to an agent that answers in lines of JSON. "next" gets each line and gives what to say, and the result once there is one.
fn talk<T>(mut c: Child, first: Value, mut next: impl FnMut(&Value) -> (Vec<Value>, Option<T>)) -> Option<T> {
    let (mut to, from, (tx, rx)) = (c.stdin.take()?, c.stdout.take()?, mpsc::channel());
    std::thread::spawn(move || { for l in BufReader::new(from).lines() { let Ok(l) = l else { break }; if tx.send(l).is_err() { break } } });
    let (end, mut out) = (Instant::now() + WAIT, None);
    let mut say = |v: &Value| writeln!(to, "{v}").and_then(|_| to.flush()).is_ok();
    if say(&first) {
        'all: while out.is_none() && let Ok(l) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
            let Ok(v) = serde_json::from_str(&l) else { continue };
            let (more, done) = next(&v);
            for m in &more { if !say(m) { break 'all } }
            out = done;
        }
    }
    drop(to); // it ends by itself then
    std::thread::spawn(move || { for _ in 0..100 { if !matches!(c.try_wait(), Ok(None)) { return } std::thread::sleep(Duration::from_millis(100)) } let _ = c.kill(); let _ = c.wait(); });
    out
}
fn printed(name: &str, args: &[&str], at: &Path) -> Option<String> {
    let mut c = start(name, args, at, None)?;
    drop(c.stdin.take());
    let from = c.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || { let mut b = vec![]; let _ = from.take(4 << 20).read_to_end(&mut b); let _ = tx.send(b); });
    let b = rx.recv_timeout(WAIT).ok();
    if b.is_none() { let _ = c.kill(); }
    let _ = c.wait();
    Some(String::from_utf8_lossy(&b?).into_owned())
}

/// Asks the agent itself. Nothing is sent to a model, and neither its hooks nor its servers are started. None when it did not answer.
pub fn offers(agent: Agent, cwd: &Path, account: Option<&str>) -> Option<Vec<Offer>> {
    let all: Vec<Offer> = match agent {
        Agent::Claude => {
            let quiet = home().join("no-hooks.json");
            write_whole(&quiet, r#"{"disableAllHooks":true}"#).ok()?;
            let homes = homes();
            let of = match account { Some(a) => Some(homes.of_account(a)?.as_path()), None => None };
            let c = start("claude", &["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--settings", quiet.to_str()?], cwd, of)?;
            talk(c, json!({ "type": "control_request", "request_id": "1", "request": { "subtype": "initialize" } }), |v| (vec![], (v["type"] == "control_response").then(|| v["response"]["response"]["commands"].as_array().into_iter().flatten().filter_map(|c| offer(&c["name"], &c["description"], &c["argumentHint"])).collect())))?
        }
        Agent::Codex => codex(json!({ "method": "skills/list", "params": { "cwds": [cwd] } }), |r| Some(r["data"][0]["skills"].as_array().into_iter().flatten().filter(|s| s["enabled"] != false).filter_map(|s| offer(&s["name"], &s["description"], &Value::Null)).collect()))?,
        Agent::Copilot => {
            let mut all = in_help(&printed("copilot", &["help", "commands"], cwd)?);
            let skills: Value = printed("copilot", &["skill", "list", "--json"], cwd).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
            all.extend(skills.as_array().into_iter().flatten().filter(|s| s["enabled"] != false).filter_map(|s| offer(&s["name"], &s["description"], &Value::String("skill".into()))));
            all
        }
        _ => return None,
    };
    let mut seen = HashSet::new();
    Some(all.into_iter().filter(|o| seen.insert(o.name.clone())).collect())
}
/// Lines such as "    /model      Select the AI model".
fn in_help(text: &str) -> Vec<Offer> {
    text.lines().filter_map(|l| { let c = re!(r"^\s{2,}/([a-z][\w-]*)\s{2,}(\S.*)$").captures(l).ok().flatten()?; offer(&json!(&c[1]), &json!(&c[2]), &Value::Null) }).collect()
}
/// Asks Codex one thing.
fn codex<T>(what: Value, take: impl Fn(&Value) -> Option<T>) -> Option<T> {
    let c = start("codex", &["app-server"], &home(), None)?;
    talk(c, json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "shellbay", "version": env!("CARGO_PKG_VERSION") } } }), |v| {
        if v["id"] == 1 { let mut w = what.clone(); w["id"] = 2.into(); (vec![json!({ "method": "initialized" }), w], None) }
        else if v["id"] == 2 { (vec![], Some(take(&v["result"]))) } else { (vec![], None) }
    })?
}

// ---- files
#[derive(Serialize, Debug, PartialEq)]
pub struct Found { path: String, folder: bool }
const MOST_FILES: usize = 60_000;
const MOST_FOUND: usize = 40;
const FRESH: Duration = Duration::from_secs(20);
static LISTS: Mutex<Option<HashMap<PathBuf, (Instant, std::sync::Arc<Vec<String>>)>>> = Mutex::new(None);

/// The files and folders below a folder that fit what was typed, the best first. Without anything typed, what is directly in it.
pub fn find(cwd: &Path, typed: &str) -> Vec<Found> {
    let known = LISTS.lock().unwrap().get_or_insert_default().get(cwd).filter(|l| l.0.elapsed() < FRESH).map(|l| l.1.clone());
    let all = known.unwrap_or_else(|| {
        let l = std::sync::Arc::new(files::listed(cwd, MOST_FILES).unwrap_or_else(|| walked(cwd)));
        let mut lists = LISTS.lock().unwrap();
        let lists = lists.get_or_insert_default();
        lists.retain(|_, l| l.0.elapsed() < FRESH);
        lists.insert(cwd.into(), (Instant::now(), l.clone()));
        l
    });
    fitting(&all, typed)
}
fn walked(root: &Path) -> Vec<String> {
    let (mut out, mut left, end) = (vec![], std::collections::VecDeque::from([root.to_path_buf()]), Instant::now() + Duration::from_secs(2));
    while let Some(d) = left.pop_front() {
        for e in fs::read_dir(d).into_iter().flatten().flatten() {
            if out.len() >= MOST_FILES || Instant::now() > end { return out }
            let (Ok(kind), name) = (e.file_type(), e.file_name().to_string_lossy().into_owned()) else { continue };
            if kind.is_dir() { if !matches!(name.as_str(), "node_modules" | ".git" | "target" | "AppData" | "$RECYCLE.BIN" | "__pycache__" | ".venv") { left.push_back(e.path()) } }
            else if kind.is_file() && let Ok(p) = e.path().strip_prefix(root) { out.push(p.to_string_lossy().replace('\\', "/")) }
        }
    }
    out
}
fn fitting(all: &[String], typed: &str) -> Vec<Found> {
    let t = typed.replace('\\', "/").to_lowercase();
    let (mut seen, mut out) = (HashSet::new(), Vec::<((u8, usize, String), Found)>::new());
    // "src/" and "src/ca" look in that folder first
    let (within, part) = t.rsplit_once('/').map_or(("", t.as_str()), |(a, b)| (a, b));
    let mut take = |path: &str, folder: bool| {
        let low = path.to_lowercase();
        let (above, name) = low.rsplit_once('/').unwrap_or(("", &low));
        let here = above == within;
        let rank = if here && name.starts_with(part) { if folder { 0 } else { 1 } } else if t.is_empty() || part.is_empty() { return } else if name.starts_with(&t) { 2 } else if name.contains(&t) { 3 } else if low.contains(&t) { 4 } else { return };
        out.push(((rank, if rank < 2 { 0 } else { path.matches('/').count() }, low.clone()), Found { path: path.into(), folder }));
    };
    for f in all {
        take(f, false);
        let mut p = f.as_str();
        while let Some((d, _)) = p.rsplit_once('/') { if !seen.insert(d) { break } take(d, true); p = d; }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out.into_iter().take(MOST_FOUND).map(|o| o.1).collect()
}

// ---- copies of a chat
/// Makes a chat that ends with the message said at that time, and gives its ID. The first one is only read.
pub fn fork(agent: Agent, chat: &str, at: i64) -> Result<String, String> { fork_in(agent, chat, at, &homes()) }
fn fork_in(agent: Agent, chat: &str, at: i64, homes: &Homes) -> Result<String, String> {
    let log = log_of(agent, chat, homes).ok_or("The text of this chat is not there anymore")?;
    match agent {
        Agent::Claude => {
            let id = uuid::Uuid::new_v4().to_string();
            cut(&log, &log.with_file_name(format!("{id}.jsonl")), chat, &id, at)?;
            Ok(id)
        }
        Agent::Codex => {
            let turn = turn_at(&log, at).ok_or("That message was not found in the chat")?;
            codex(json!({ "method": "thread/fork", "params": { "threadId": chat, "lastTurnId": turn, "excludeTurns": true } }), |r| r["thread"]["id"].as_str().map(str::to_owned)).ok_or("Codex could not make a copy up to there".into())
        }
        _ => Err("This agent cannot copy a chat up to a message".into()),
    }
}
/// Copies whole lines up to the last one with that time that has something Claude or the person said.
fn cut(from: &Path, to: &Path, old: &str, new: &str, at: i64) -> Result<(), String> {
    let wrong = |e: std::io::Error| format!("The copy could not be made: {e}");
    let lines = || File::open(from).map(|f| BufReader::with_capacity(1 << 20, f).split(b'\n'));
    let mut last = None;
    for (i, l) in lines().map_err(wrong)?.enumerate() {
        let l = l.map_err(wrong)?;
        // most lines are not looked into
        let Some(m) = find_in(&l, b"\"message\"").then(|| serde_json::from_slice::<Value>(&l).ok()).flatten() else { continue };
        let says = |c: &Value| c.is_string() || c.as_array().is_some_and(|a| a.iter().any(|b| b["type"] == "text"));
        if m["timestamp"].as_str().is_some_and(|t| time(t) == at) && m["isSidechain"] != true && says(&m["message"]["content"]) { last = Some(i) }
    }
    let last = last.ok_or("That message was not found in the chat")?;
    let mut out = fs::OpenOptions::new().write(true).create_new(true).open(to).map(std::io::BufWriter::new).map_err(wrong)?;
    let (a, b) = (format!("\"sessionId\":\"{old}\""), format!("\"sessionId\":\"{new}\""));
    let done = (|| {
        for l in lines()?.take(last + 1) {
            let l = l?;
            match std::str::from_utf8(&l) { Ok(t) => out.write_all(t.replace(&a, &b).as_bytes())?, Err(_) => out.write_all(&l)? }
            out.write_all(b"\n")?;
        }
        out.flush()
    })();
    if done.is_err() { drop(out); let _ = fs::remove_file(to); } // only the file that was just made
    done.map_err(wrong)
}
fn find_in(l: &[u8], what: &[u8]) -> bool { l.windows(what.len()).any(|w| w == what) }
/// The turn that was going on at that time.
fn turn_at(log: &Path, at: i64) -> Option<String> {
    let mut turn = None;
    for l in BufReader::new(File::open(log).ok()?).lines() {
        let l = l.ok()?;
        if !l.contains("\"turn_context\"") && !l.contains("\"task_started\"") { continue }
        let Ok(m) = serde_json::from_str::<Value>(&l) else { continue };
        if m["timestamp"].as_str().is_some_and(|t| time(t) > at) { break }
        let p = &m["payload"];
        if let Some(t) = p["turn_id"].as_str().or_else(|| p["turn_attribution"]["turn_id"].as_str()) { turn = Some(t.to_owned()) }
    }
    turn
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn what_was_typed_finds_files_and_folders() {
        let all: Vec<String> = ["readme.md", "src/cart.ts", "src/pay/card.ts", "src/pay/index.ts", "docs/cart notes.md"].map(str::to_owned).to_vec();
        let got = |t: &str| fitting(&all, t).into_iter().map(|f| if f.folder { f.path + "/" } else { f.path }).collect::<Vec<_>>();
        assert_eq!(got(""), ["docs/", "src/", "readme.md"]);
        assert_eq!(got("src/"), ["src/pay/", "src/cart.ts"]);
        assert_eq!(got("car"), ["docs/cart notes.md", "src/cart.ts", "src/pay/card.ts"]);
        assert_eq!(got("SRC\\pay\\c"), ["src/pay/card.ts"]);
        assert!(got("nothing").is_empty());
    }
    #[test]
    fn help_lists_commands() {
        let l = in_help("Commands:\n\n  Code:\n    /model      Select it\n    /add-dir    Allow a folder\n  /not-one\n");
        assert_eq!(l.iter().map(|o| (o.name.as_str(), o.about.as_str())).collect::<Vec<_>>(), [("model", "Select it"), ("add-dir", "Allow a folder")]);
        assert_eq!(offer(&json!("a b; rm"), &Value::Null, &Value::Null), None);
    }
    #[test]
    fn a_copy_ends_with_the_chosen_message_and_the_first_stays() {
        let dir = env::temp_dir().join(format!("shellbay-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let line = |s: u8, who: &str, what: &str| format!(r#"{{"type":"{who}","sessionId":"old","timestamp":"1970-01-01T00:00:0{s}.000Z","message":{{"content":[{what}]}}}}"#);
        let text = |t: &str| format!(r#"{{"type":"text","text":"{t}"}}"#);
        let log = [line(1, "user", &text("one")), line(2, "assistant", &text("two")), line(2, "assistant", r#"{"type":"tool_use"}"#), line(3, "user", &text("three"))].join("\n") + "\n";
        let (a, b) = (dir.join("old.jsonl"), dir.join("new.jsonl"));
        fs::write(&a, &log).unwrap();
        cut(&a, &b, "old", "new", 2000).unwrap();
        let got = fs::read_to_string(&b).unwrap();
        assert_eq!(got.lines().count(), 2);
        assert!(got.contains("two") && !got.contains("\"old\"") && !got.contains("three"));
        assert_eq!(fs::read_to_string(&a).unwrap(), log);
        assert!(cut(&a, &b, "old", "new", 2000).is_err(), "nothing is written over");
        assert!(cut(&a, &dir.join("x.jsonl"), "old", "new", 2500).is_err() && !dir.join("x.jsonl").exists());
        let codex = dir.join("c.jsonl");
        fs::write(&codex, [(1, "t1"), (5, "t2")].map(|(s, t)| format!(r#"{{"timestamp":"1970-01-01T00:00:0{s}.000Z","type":"turn_context","payload":{{"turn_id":"{t}"}}}}"#)).join("\n")).unwrap();
        assert_eq!((turn_at(&codex, 3000).as_deref(), turn_at(&codex, 9000).as_deref(), turn_at(&codex, 500)), (Some("t1"), Some("t2"), None));
        let _ = fs::remove_dir_all(&dir);
    }
}
/// With the real agents on this PC. Run by hand: cargo test real_agents -- --ignored --nocapture
#[test] #[ignore]
fn real_agents_say_what_they_have() {
    for a in [Agent::Claude, Agent::Codex, Agent::Copilot] {
        let (began, l) = (Instant::now(), offers(a, &env::current_dir().unwrap(), None));
        println!("{a:?} {:?} {:?} {:?}", began.elapsed(), l.as_ref().map(Vec::len), l.unwrap_or_default().iter().take(3).map(|o| &o.name).collect::<Vec<_>>());
    }
}
