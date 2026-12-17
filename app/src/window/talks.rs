//! Which agents talk to each other. Claude can send a message to another Claude on this PC, and the one that gets it writes down who sent it. Nothing is changed there.
use crate::{base::{home::{Homes, homes}, logs::{log_of, time}, text::{clean_line, is_chat_id}, types::Agent}, re};
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, fs::{self, File}, io::{Read, Seek, SeekFrom}, path::PathBuf, sync::Mutex};

/// Of a chat that is looked at for the first time, only the end is read.
const FIRST: u64 = 1 << 20;
const MARK: &str = "<cross-session-message ";

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Talk { from: String, to: String, at: i64, said: String }
#[derive(Clone)]
struct Heard { pipe: String, name: String, at: i64, said: String }
#[derive(Default)]
struct Known { /** How far each chat was read, and the last thing each other one said in it. */ chats: HashMap<PathBuf, (u64, Vec<Heard>)>, /** Whose pipe it is. Kept after that Claude ended. */ pipes: HashMap<String, String> }
#[derive(Default)]
pub struct Talks(Mutex<Known>);

fn pipe(v: &str) -> String { v.strip_prefix("uds:").unwrap_or(v).to_lowercase() }
/// A message that came in. The same words in what a program printed, or in what someone wrote, are not one.
fn heard(line: &str) -> Option<Heard> {
    if !line.contains("cross-session-message") { return None }
    let m: Value = serde_json::from_str(line).ok()?;
    let c = &m["message"]["content"];
    let text = match m["type"].as_str()? { "queue-operation" => m["content"].as_str()?, "user" => c.as_str().or_else(|| c.as_array()?.iter().find_map(|b| b["text"].as_str().filter(|t| t.starts_with(MARK))))?, _ => return None };
    let (head, said) = text.strip_prefix(MARK)?.split_once('>')?;
    let of = |k: &str| head.split_once(&format!("{k}=\"")).and_then(|r| r.1.split_once('"')).map_or("", |r| r.0).to_owned();
    let said = re!(r"(?s)</cross-session-message>.*$").replace(said, "").into_owned();
    Some(Heard { pipe: pipe(&of("from")), name: of("from-name"), at: time(m["timestamp"].as_str()?), said: clean_line(&said, 200) })
}

impl Talks {
    /// The last message between each two of these chats.
    pub fn among(&self, chats: &[String]) -> Vec<Talk> { self.in_homes(chats, &homes()) }
    fn in_homes(&self, chats: &[String], at: &Homes) -> Vec<Talk> {
        let mut known = self.0.lock().unwrap();
        let mut names: HashMap<String, Vec<String>> = HashMap::new();
        for f in at.claudes().flat_map(|c| fs::read_dir(c.join("sessions")).into_iter().flatten().flatten()) {
            let Some(m) = fs::read_to_string(f.path()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
            let Some(chat) = m["sessionId"].as_str().filter(|c| is_chat_id(c)) else { continue };
            if let Some(p) = m["messagingSocketPath"].as_str() { known.pipes.insert(pipe(p), chat.into()); }
            if let Some(n) = m["name"].as_str() { names.entry(n.into()).or_default().push(chat.into()) }
        }
        let mut out: Vec<Talk> = vec![];
        for to in chats.iter().filter(|c| is_chat_id(c)) {
            let Some(log) = log_of(Agent::Claude, to, at) else { continue };
            let Ok(size) = fs::metadata(&log).map(|m| m.len()) else { continue };
            let (read, mut all) = known.chats.remove(&log).filter(|k| k.0 <= size).unwrap_or((size.saturating_sub(FIRST), vec![]));
            let mut bytes = vec![];
            if size > read { let _ = File::open(&log).and_then(|mut f| { f.seek(SeekFrom::Start(read))?; f.take(size - read).read_to_end(&mut bytes) }); }
            // a line that is still being written is read the next time
            let whole = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
            for h in String::from_utf8_lossy(&bytes[..whole]).lines().filter_map(heard) { all.retain(|a| a.pipe != h.pipe || a.name != h.name); all.push(h) }
            for h in &all {
                // a name can belong to more than one, and then it says nothing
                let from = known.pipes.get(&h.pipe).or_else(|| names.get(&h.name).filter(|n| n.len() == 1).map(|n| &n[0]));
                if let Some(from) = from.filter(|f| *f != to && chats.contains(f)) { out.push(Talk { from: from.clone(), to: to.clone(), at: h.at, said: h.said.clone() }) }
            }
            known.chats.insert(log, (read + whole as u64, all));
        }
        out.sort_by_key(|t| std::cmp::Reverse(t.at));
        out
    }
}

#[test]
fn messages_between_chats_are_found() {
    use std::io::Write;
    let dir = std::env::temp_dir().join(format!("shellbay-test-talks-{}", std::process::id()));
    let id = |n: u32| format!("11111111-2222-4333-8444-{n:012}");
    let at = Homes { more: vec![], claude: dir.join("c"), codex: dir.join("x"), copilot: dir.join("p") };
    let (p, open) = (at.claude.join("projects").join("a"), at.claude.join("sessions"));
    fs::create_dir_all(&p).unwrap(); fs::create_dir_all(&open).unwrap();
    for n in 1..=3 { fs::write(open.join(format!("{n}.json")), serde_json::json!({ "pid": n, "sessionId": id(n), "name": format!("Chat {n}"), "messagingSocketPath": format!(r"\\.\pipe\LOCAL\cc-msg-{n}") }).to_string()).unwrap() }
    let text = |n: u32, said: &str| format!("<cross-session-message from=\"uds:\\\\.\\pipe\\LOCAL\\cc-msg-{n}\" from-name=\"Chat {n}\" from-mode=\"prompting\">\n{said}\n</cross-session-message>");
    let line = |v: Value| format!("{v}\n");
    let log = p.join(format!("{}.jsonl", id(2)));
    fs::write(&log, [
        line(serde_json::json!({ "type": "queue-operation", "operation": "enqueue", "timestamp": "2026-12-17T10:00:00Z", "content": text(1, "Hello, which build?") })),
        // only printed
        line(serde_json::json!({ "type": "user", "timestamp": "2026-12-17T10:01:00Z", "message": { "content": [{ "type": "tool_result", "content": text(3, "no") }] } })),
        line(serde_json::json!({ "type": "user", "timestamp": "2026-12-17T10:01:00Z", "message": { "content": format!("what is {}", text(3, "no")) } })),
    ].concat()).unwrap();
    for n in [1, 3] { fs::write(p.join(format!("{}.jsonl", id(n))), "{}\n").unwrap() }
    let (t, all) = (Talks::default(), [id(1), id(2), id(3)]);
    let one = |n: u32, to: u32, when: &str, said: &str| Talk { from: id(n), to: id(to), at: time(when), said: said.into() };
    assert_eq!(t.in_homes(&all, &at), [one(1, 2, "2026-12-17T10:00:00Z", "Hello, which build?")]);
    assert!(t.in_homes(&all[1..], &at).is_empty(), "the other one is not asked about");
    // half a line, then the rest of it
    let next = line(serde_json::json!({ "type": "user", "timestamp": "2026-12-17T10:05:00Z", "message": { "content": [{ "type": "text", "text": text(3, "Mine too") }] } }));
    let mut f = fs::OpenOptions::new().append(true).open(&log).unwrap();
    f.write_all(&next.as_bytes()[..40]).unwrap();
    assert_eq!(t.in_homes(&all, &at).len(), 1);
    f.write_all(&next.as_bytes()[40..]).unwrap();
    fs::remove_file(open.join("3.json")).unwrap(); // it has ended since
    assert_eq!(t.in_homes(&all, &at)[0], one(3, 2, "2026-12-17T10:05:00Z", "Mine too"));
    drop(f); fs::remove_dir_all(dir).unwrap();
}
