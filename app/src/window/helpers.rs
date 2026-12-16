//! The agents that an agent started, from what Claude and Codex write down about them. Nothing is changed there. Copilot does not write down enough.
use crate::{base::{asked::files_under, home::{Homes, homes}, logs::{Fact, Who, lines_of, log_of, time}, now, text::{clean_line, is_chat_id}, types::Agent}, re};
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, fs::{self, File}, io::{BufRead, BufReader, Read, Seek, SeekFrom}, path::{Path, PathBuf}, sync::Mutex, time::UNIX_EPOCH};

const TAIL: u64 = 64 << 10;
/// One that has not written for this long, and never said it was done, was cut off.
const SILENT: i64 = 30 * 60_000;
const MOST: usize = 300;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum State { Working, Done, Stopped }
#[derive(Serialize, Clone, Debug)]
pub struct Helper {
    id: String,
    /// The helper that started it. None when the chat itself did.
    parent: Option<String>,
    title: String,
    /// Its kind and model, when known.
    kind: String, model: String,
    state: State, began: i64, at: i64,
    /// The last thing it said or ran, while it is working.
    doing: String,
}

/// What does not change in a file, or only when the file does.
#[derive(Default)]
pub struct Helpers { claude: Mutex<HashMap<PathBuf, (i64, Helper)>>, codex: Mutex<HashMap<PathBuf, Option<(String, Helper)>>> }

fn changed(f: &Path) -> i64 { fs::metadata(f).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64) }
fn s(v: &Value) -> &str { v.as_str().unwrap_or("") }
fn first_line(f: &Path) -> Option<Value> { let mut l = String::new(); BufReader::new(File::open(f).ok()?).take(4 << 20).read_line(&mut l).ok()?; serde_json::from_str(&l).ok() }
/// When a file made of dated lines began. The first lines of some have no date.
fn begun(f: &Path) -> i64 {
    let Ok(file) = File::open(f) else { return 0 };
    let dated = BufReader::new(file.take(4 << 20)).lines().map_while(Result::ok).take(50).find_map(|l| re!(r#""timestamp":"([^"]+)""#).captures(l.as_str()).ok().flatten().and_then(|c| Some(time(c.get(1)?.as_str()))).filter(|t| *t > 0));
    dated.unwrap_or_else(|| fs::metadata(f).and_then(|m| m.created()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64))
}
fn tail(f: &Path) -> String {
    let Ok(mut f) = File::open(f) else { return String::new() };
    let size = f.metadata().map_or(0, |m| m.len());
    let mut b = vec![];
    let _ = f.seek(SeekFrom::Start(size.saturating_sub(TAIL))).and_then(|_| f.take(TAIL).read_to_end(&mut b));
    String::from_utf8_lossy(&b).into_owned()
}
fn doing(agent: Agent, tail: &str) -> String {
    tail.lines().rev().flat_map(|l| lines_of(agent, l).into_iter().rev()).find_map(|f| match f { Fact::Said { who: Who::Agent | Who::Ran | Who::File, text, .. } => Some(clean_line(&text, 200)), _ => None }).unwrap_or_default()
}
fn state(done: bool, at: i64) -> State { if done { State::Done } else if now() - at < SILENT { State::Working } else { State::Stopped } }

/// Where Claude keeps the chat of a helper.
pub fn claude_log(chat: &str, helper: &str, at: &Homes) -> Option<PathBuf> {
    if !is_chat_id(chat) || !re!(r"^[0-9A-Za-z_-]{1,80}$").is_match(helper).unwrap_or(false) { return None }
    Some(log_of(Agent::Claude, chat, at)?.with_extension("").join("subagents").join(format!("agent-{helper}.jsonl"))).filter(|f| f.is_file())
}

impl Helpers {
    /// Those of one chat, in the order they were started.
    pub fn of(&self, agent: Agent, chat: &str) -> Vec<Helper> { self.in_homes(agent, chat, &homes()) }
    fn in_homes(&self, agent: Agent, chat: &str, at: &Homes) -> Vec<Helper> {
        if !is_chat_id(chat) { return vec![] }
        let mut out = match agent { Agent::Claude => self.claude(chat, at), Agent::Codex => self.codex(chat, at), _ => vec![] };
        out.sort_by_key(|h| h.began);
        if out.len() > MOST { out.drain(..out.len() - MOST); }
        out
    }
    fn claude(&self, chat: &str, at: &Homes) -> Vec<Helper> {
        let Some(log) = log_of(Agent::Claude, chat, at) else { return vec![] };
        let mut known = self.claude.lock().unwrap();
        fs::read_dir(log.with_extension("").join("subagents")).into_iter().flatten().flatten().filter_map(|e| {
            let meta = e.path();
            let id = meta.file_name()?.to_str()?.strip_prefix("agent-")?.strip_suffix(".meta.json")?.to_owned();
            let log = meta.with_file_name(format!("agent-{id}.jsonl"));
            let stamp = changed(&meta).max(changed(&log));
            if let Some((s, h)) = known.get(&meta) && *s == stamp && h.state != State::Working { return Some(h.clone()) }
            let m: Value = serde_json::from_str(&fs::read_to_string(&meta).ok()?).ok()?;
            let (written, done) = (changed(&log), m["finished"] == true);
            let h = Helper {
                parent: m["parentAgentId"].as_str().map(str::to_owned), title: clean_line(s(&m["description"]), 120), kind: clean_line(s(&m["agentType"]), 60), model: clean_line(Some(s(&m["model"])).filter(|m| *m != "inherit").unwrap_or(""), 60),
                state: state(done, written), began: known.get(&meta).map(|k| k.1.began).unwrap_or_else(|| begun(&log)), at: written, doing: if done { String::new() } else { doing(Agent::Claude, &tail(&log)) }, id,
            };
            known.insert(meta, (stamp, h.clone()));
            Some(h)
        }).collect()
    }
    /// In Codex a helper is a chat of its own, which names the one that started it.
    fn codex(&self, chat: &str, at: &Homes) -> Vec<Helper> {
        let Some(mine) = log_of(Agent::Codex, chat, at) else { return vec![] };
        let mut files = vec![];
        files_under(&at.codex.join("sessions"), &|n| n.ends_with(".jsonl"), &mut files);
        files.retain(|f| *f > mine); // their names begin with the time, and a helper is younger
        let mut known = self.codex.lock().unwrap();
        for f in &files {
            if known.contains_key(f) { continue }
            // a file that was made a moment ago may not have its first line yet
            let Some(m) = first_line(f) else { continue };
            let p = &m["payload"];
            let one = (p["thread_source"] == "subagent").then(|| (s(&p["parent_thread_id"]).to_owned(), Helper {
                id: s(&p["id"]).into(), parent: None, title: clean_line(Some(s(&p["agent_path"]).trim_start_matches("/root/").replace('_', " ")).filter(|t| !t.is_empty()).as_deref().unwrap_or(s(&p["agent_nickname"])), 120),
                kind: clean_line(s(&p["agent_nickname"]), 60), model: String::new(), state: State::Working, began: time(s(&p["timestamp"])), at: 0, doing: String::new(),
            }));
            known.insert(f.clone(), one.filter(|o| is_chat_id(&o.0) && is_chat_id(&o.1.id)));
        }
        // theirs too, however deep
        let (mut out, mut parents): (Vec<Helper>, Vec<String>) = (vec![], vec![chat.into()]);
        while let Some(parent) = parents.pop() {
            for f in &files {
                let Some(Some((p, h))) = known.get(f) else { continue };
                if *p != parent || out.iter().any(|o| o.id == h.id) { continue }
                let (end, at) = (tail(f), changed(f));
                let last = ["task_complete", "turn_aborted", "task_started"].into_iter().filter_map(|k| Some((end.rfind(&format!("\"type\":\"{k}\""))?, k))).max();
                parents.push(h.id.clone());
                out.push(Helper { parent: (parent != chat).then(|| parent.clone()), state: state(last.is_some_and(|l| l.1 != "task_started"), at), at, doing: doing(Agent::Codex, &end), ..h.clone() });
            }
        }
        out
    }
}

#[test]
fn helpers_are_found_with_who_started_them() {
    let dir = std::env::temp_dir().join(format!("shellbay-test-helpers-{}", std::process::id()));
    let id = |n: u32| format!("11111111-2222-4333-8444-{n:012}");
    let at = Homes { more: vec![], claude: dir.join("c"), codex: dir.join("x"), copilot: dir.join("p") };
    let (p, day) = (at.claude.join("projects").join("a"), at.codex.join("sessions").join("2026").join("12").join("16"));
    let sub = p.join(id(1)).join("subagents");
    fs::create_dir_all(&sub).unwrap(); fs::create_dir_all(&day).unwrap();
    fs::write(p.join(format!("{}.jsonl", id(1))), "{}\n").unwrap();
    let claude = |n: &str, meta: &str, when: &str| {
        fs::write(sub.join(format!("agent-{n}.meta.json")), meta).unwrap();
        fs::write(sub.join(format!("agent-{n}.jsonl")), format!("{{\"type\":\"fork-context\"}}\n{{\"type\":\"user\",\"isSidechain\":true,\"timestamp\":\"{when}\",\"message\":{{\"content\":\"Go\"}}}}\n{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"name\":\"Bash\",\"input\":{{\"command\":\"npm test\"}}}}]}}}}\n")).unwrap();
    };
    claude("b", r#"{"agentType":"fork","description":"Check the tax","parentAgentId":"a","model":"inherit"}"#, "2026-12-16T10:01:00Z");
    claude("a", r#"{"agentType":"Explore","description":"Read the cart","model":"haiku","finished":true}"#, "2026-12-16T10:00:00Z");
    let h = Helpers::default();
    let got: Vec<_> = h.in_homes(Agent::Claude, &id(1), &at).into_iter().inspect(|h| assert!(h.began >= time("2026-12-16T10:00:00Z") && h.began <= time("2026-12-16T10:01:00Z"))).map(|h| (h.id, h.parent, h.title, h.state, h.doing)).collect();
    assert_eq!(got, [("a".into(), None, "Read the cart".into(), State::Done, String::new()), ("b".to_string(), Some("a".to_string()), "Check the tax".to_string(), State::Working, "npm test".to_string())]);
    assert!(claude_log(&id(1), "a", &at).is_some() && claude_log(&id(1), r"..\..\a", &at).is_none());

    let codex = |n: u32, from: Option<u32>, end: &str| fs::write(day.join(format!("rollout-2026-12-16T10-0{n}-00-{}.jsonl", id(n))), format!("{}\n{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"task_started\"}}}}\n{end}\n",
        from.map_or(format!("{{\"type\":\"session_meta\",\"payload\":{{\"id\":\"{}\"}}}}", id(n)), |f| format!("{{\"type\":\"session_meta\",\"payload\":{{\"id\":\"{}\",\"thread_source\":\"subagent\",\"parent_thread_id\":\"{}\",\"agent_path\":\"/root/copy_audit\",\"agent_nickname\":\"James\",\"timestamp\":\"2026-12-16T10:0{n}:00Z\"}}}}", id(n), id(f))))).unwrap();
    codex(1, None, ""); codex(2, Some(1), "{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\"}}"); codex(3, Some(2), ""); codex(4, None, ""); codex(5, Some(4), "");
    let got: Vec<_> = h.in_homes(Agent::Codex, &id(1), &at).into_iter().map(|h| (h.id, h.parent, h.title, h.kind, h.state)).collect();
    assert_eq!(got, [(id(2), None, "copy audit".to_string(), "James".to_string(), State::Done), (id(3), Some(id(2)), "copy audit".into(), "James".into(), State::Working)]);
    fs::remove_dir_all(dir).unwrap();
}

/// Real chats, only read: SHELLBAY_LOOK="claude <id>" cargo test real_helpers -- --ignored --nocapture
#[test]
#[ignore]
fn real_helpers() {
    let Ok(look) = std::env::var("SHELLBAY_LOOK") else { return };
    let (agent, chat) = look.split_once(' ').unwrap();
    let h = Helpers::default();
    for _ in 0..3 {
        let began = std::time::Instant::now();
        let all = h.of(if agent == "codex" { Agent::Codex } else { Agent::Claude }, chat);
        println!("{} in {:?}: {:?}", all.len(), began.elapsed(), all.iter().map(|h| (&h.state, h.parent.is_some(), h.began > 0, h.title.len(), h.doing.len())).take(8).collect::<Vec<_>>());
    }
}
