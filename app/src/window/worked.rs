//! How long each agent worked lately and how many tokens it used, from the times and numbers it writes down itself.
//! Days are up to the window, because it knows the time zone. Here everything is kept by the hour.
use crate::base::{asked::files_under, home::{Homes, home, homes}, logs::time, now, types::Agent};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::{BTreeMap, HashMap, HashSet}, fs, io::{BufRead, BufReader, Seek, SeekFrom}, path::{Path, PathBuf}, sync::{Mutex, atomic::{AtomicBool, Ordering::Relaxed}}, time::{Duration, UNIX_EPOCH}};

const HOUR: i64 = 3_600_000;
const KEPT: i64 = 8 * 24 * HOUR;
/// A longer silence was waiting for something, such as an answer.
const GAP: i64 = 10 * 60_000;
const FILE: &str = "worked.json";
const VERSION: u32 = 1;

/// Milliseconds worked, then tokens: new ones sent, read again from the cache, and written.
type Sum = [u64; 4];
#[derive(Default, Serialize, Deserialize)]
struct Seen {
    read: u64, /** When the latest thing was written. */ at: i64,
    /// The last answer, which Claude writes down several times as it grows. For Codex, all of the chat so far.
    id: String, last: [u64; 3],
    hours: BTreeMap<i64, Sum>,
}
#[derive(Default, Serialize, Deserialize)]
struct State { version: u32, files: HashMap<String, Seen> }

#[derive(Deserialize)]
struct Line<'a> { #[serde(borrow, default, rename = "type")] kind: Option<std::borrow::Cow<'a, str>>, #[serde(borrow, default)] timestamp: Option<std::borrow::Cow<'a, str>>, #[serde(default)] message: Option<Message>, #[serde(default)] payload: Option<Payload> }
#[derive(Deserialize)]
struct Message { #[serde(default)] id: Option<String>, #[serde(default)] model: Option<String>, #[serde(default)] usage: Option<Value> }
#[derive(Deserialize)]
struct Payload { #[serde(default, rename = "type")] kind: Option<String>, #[serde(default)] info: Option<Value> }

impl Seen {
    fn line(&mut self, agent: Agent, helper: bool, line: &str) {
        let Ok(m) = serde_json::from_str::<Line>(line) else { return };
        let (at, kind) = (time(m.timestamp.as_deref().unwrap_or("")), m.kind.as_deref().unwrap_or(""));
        if at == 0 { return }
        let inner = m.payload.as_ref().and_then(|p| p.kind.as_deref()).unwrap_or("");
        let begins = match agent {
            Agent::Claude if !matches!(kind, "user" | "assistant") => return,
            Agent::Claude => kind == "user" && !line.contains("\"type\":\"tool_result\""),
            Agent::Codex => matches!(inner, "task_started" | "user_message"),
            _ => kind == "user.message" || kind.starts_with("session."),
        };
        let gap = at - self.at;
        // a helper works while the one that started it waits, so its time is not added
        if !begins && !helper && self.at > 0 && (0..=GAP).contains(&gap) { self.add(at, [gap as u64, 0, 0, 0]) }
        self.at = self.at.max(at);
        let n = |v: &Value| v.as_u64().unwrap_or(0);
        match agent {
            Agent::Claude => if let Some((m, u)) = m.message.as_ref().and_then(|m| Some((m, m.usage.as_ref().filter(|u| u.is_object())?))).filter(|(m, _)| kind == "assistant" && m.model.as_deref() != Some("<synthetic>")) {
                let (id, new) = (m.id.clone().unwrap_or_default(), [n(&u["input_tokens"]) + n(&u["cache_creation_input_tokens"]), n(&u["cache_read_input_tokens"]), n(&u["output_tokens"])]);
                let was = if !id.is_empty() && self.id == id { self.last } else { [0; 3] };
                self.used(at, new, was);
                (self.id, self.last) = (id, new);
            },
            Agent::Codex if inner == "token_count" => if let Some(i) = m.payload.and_then(|p| p.info).filter(Value::is_object) {
                let of = |u: &Value| { let again = n(&u["cached_input_tokens"]); [n(&u["input_tokens"]).saturating_sub(again), again, n(&u["output_tokens"])] };
                let all = of(&i["total_token_usage"]);
                // a chat that goes on from another begins with what that one used
                if self.id.is_empty() { self.used(at, of(&i["last_token_usage"]), [0; 3]) } else { self.used(at, all, self.last) }
                (self.id, self.last) = ("all".into(), all);
            },
            _ => {}
        }
    }
    fn used(&mut self, at: i64, new: [u64; 3], was: [u64; 3]) { self.add(at, [0, new[0].saturating_sub(was[0]), new[1].saturating_sub(was[1]), new[2].saturating_sub(was[2])]) }
    fn add(&mut self, at: i64, n: Sum) {
        if at < now() - KEPT || n == [0; 4] { return }
        let sum = self.hours.entry(at / HOUR).or_default();
        for (s, n) in sum.iter_mut().zip(n) { *s += n }
    }
    /// Reads what was added to a file since. An unfinished last line is left for next time.
    fn read(&mut self, agent: Agent, file: &Path, size: u64) -> std::io::Result<()> {
        if size < self.read { *self = Seen::default() } // it is another file now
        let mut f = BufReader::with_capacity(1 << 18, fs::File::open(file)?);
        f.seek(SeekFrom::Start(self.read))?;
        let (helper, mut b) = (file.components().any(|c| c.as_os_str() == "subagents"), vec![]);
        loop {
            b.clear();
            let n = f.read_until(b'\n', &mut b)?;
            if n == 0 || b.last() != Some(&b'\n') { return Ok(()) }
            self.read += n as u64;
            if let Ok(l) = std::str::from_utf8(&b) { self.line(agent, helper, l) }
        }
    }
}

/// Every log that was written to lately.
fn logs(at: &Homes) -> Vec<(Agent, PathBuf, u64)> {
    let (mut out, since, mut seen) = (vec![], now() - KEPT, HashSet::new());
    let mut add = |agent, file: PathBuf| if let Ok(m) = fs::metadata(&file) && m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).is_some_and(|t| t.as_millis() as i64 > since) { out.push((agent, file, m.len())) };
    for c in at.claudes() {
        let mut found = vec![];
        files_under(&c.join("projects"), &|n| n.ends_with(".jsonl"), &mut found);
        // a chat that was copied to another account counts once
        for f in found { if f.file_name().is_some_and(|n| seen.insert(n.to_owned())) { add(Agent::Claude, f) } }
    }
    let mut found = vec![];
    files_under(&at.codex.join("sessions"), &|n| n.ends_with(".jsonl"), &mut found);
    for f in found { add(Agent::Codex, f) }
    for d in fs::read_dir(at.copilot.join("session-state")).into_iter().flatten().flatten() { add(Agent::Copilot, d.path().join("events.jsonl")) }
    out
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static BUSY: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);

fn look() {
    let file = home().join(FILE);
    let old = || fs::read(&file).ok().and_then(|b| serde_json::from_slice::<State>(&b).ok()).filter(|s| s.version == VERSION);
    { let mut s = STATE.lock().unwrap(); if s.is_none() { *s = Some(old().unwrap_or(State { version: VERSION, ..State::default() })) } }
    let all = logs(&homes());
    let here: HashSet<String> = all.iter().map(|f| f.1.display().to_string()).collect();
    let mut new = false;
    for (agent, path, size) in all {
        let key = path.display().to_string();
        // taken out while it is read, so the window never waits for a long file
        let mut seen = { let mut s = STATE.lock().unwrap(); let files = &mut s.as_mut().unwrap().files; if files.get(&key).is_some_and(|f| f.read == size) { continue } files.remove(&key).unwrap_or_default() };
        let _ = seen.read(agent, &path, size);
        new = true;
        STATE.lock().unwrap().as_mut().unwrap().files.insert(key, seen);
        std::thread::sleep(Duration::from_millis(1)); // others go first
    }
    let mut s = STATE.lock().unwrap();
    let s = s.as_mut().unwrap();
    let oldest = (now() - KEPT) / HOUR;
    s.files.retain(|k, f| { f.hours.retain(|h, _| *h >= oldest); here.contains(k) });
    if new && let Ok(b) = serde_json::to_vec(s) { let to = file.with_extension("new"); let _ = fs::write(&to, b).and_then(|_| fs::rename(to, file)); }
}

/// What is known now. Looking for more goes on meanwhile, and "ready" says whether that was done once.
pub fn worked() -> Value {
    if !BUSY.swap(true, Relaxed) {
        std::thread::spawn(|| { let _ = std::panic::catch_unwind(look); READY.store(true, Relaxed); BUSY.store(false, Relaxed) });
    }
    let at = homes();
    let mut who: BTreeMap<(&str, String), BTreeMap<i64, Sum>> = BTreeMap::new();
    if let Some(s) = STATE.lock().unwrap().as_ref() {
        for (file, seen) in &s.files {
            let f = Path::new(file);
            let agent = if f.starts_with(&at.codex) { "codex" } else if f.starts_with(&at.copilot) { "copilot" } else { "claude" };
            let of = who.entry((agent, at.account(f).map_or_else(String::new, |a| a.1))).or_default();
            for (h, n) in &seen.hours { for (s, n) in of.entry(*h).or_default().iter_mut().zip(n) { *s += n } }
        }
    }
    json!({ "ready": READY.load(Relaxed), "who": who.into_iter().filter(|w| !w.1.is_empty()).map(|((agent, account), hours)| json!({ "agent": agent, "account": account, "hours": hours.into_iter().map(|(h, n)| json!([h * HOUR, n[0], n[1], n[2], n[3]])).collect::<Vec<_>>() })).collect::<Vec<_>>() })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn stamp(ago: i64) -> String {
        // only the distance between lines matters, so a day from the calendar near now is made by counting
        let t = now() - ago;
        let (days, ms) = (t.div_euclid(24 * HOUR), t.rem_euclid(24 * HOUR));
        let z = days + 719_468;
        let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
        let s = format!("{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", yoe + era * 400 + (m <= 2) as i64, ms / HOUR, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000);
        assert_eq!(time(&s), t);
        s
    }
    fn sum(s: &Seen) -> Sum { s.hours.values().fold([0; 4], |a, b| std::array::from_fn(|i| a[i] + b[i])) }
    const MIN: i64 = 60_000;

    #[test]
    fn claude_works_from_a_request_to_its_last_word() {
        let base = now();
        let at = |m: i64| stamp(now() - base + (200 - m) * MIN);
        let asks = |m| format!(r#"{{"type":"user","timestamp":"{}","message":{{"content":"do it"}}}}"#, at(m));
        let tool = |m| format!(r#"{{"type":"user","timestamp":"{}","message":{{"content":[{{"type":"tool_result","content":"x"}}]}}}}"#, at(m));
        let says = |m, id: &str, out: u64| format!(r#"{{"type":"assistant","timestamp":"{}","message":{{"id":"{id}","model":"claude","usage":{{"input_tokens":1,"cache_creation_input_tokens":9,"cache_read_input_tokens":100,"output_tokens":{out}}}}}}}"#, at(m));
        let mut s = Seen::default();
        for l in [asks(0), says(2, "a", 5), says(3, "a", 50), tool(8), says(9, "b", 1), asks(15), says(16, "c", 1), tool(60)] { s.line(Agent::Claude, false, &l) }
        let [ms, rest @ ..] = sum(&s);
        assert!((ms as i64 - 10 * MIN).abs() < 1000, "9 minutes and then 1, not the time before a request or a long wait: {ms}");
        assert_eq!(rest, [30, 300, 52], "an answer that is written down twice counts once");
        let mut h = Seen::default();
        for l in [asks(0), says(5, "a", 5)] { h.line(Agent::Claude, true, &l) }
        assert_eq!(sum(&h), [0, 10, 100, 5], "a helper's tokens count and its time does not");
    }
    #[test]
    fn codex_counts_up() {
        let count = |ago: i64, all: u64| format!(r#"{{"type":"event_msg","timestamp":"{}","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{all},"cached_input_tokens":0,"output_tokens":0}},"last_token_usage":{{"input_tokens":10,"cached_input_tokens":4,"output_tokens":2}}}}}}}}"#, stamp(ago * MIN));
        let mut s = Seen::default();
        for l in [count(9, 5000), count(8, 5007), count(8, 5007)] { s.line(Agent::Codex, false, &l) }
        let [_, rest @ ..] = sum(&s);
        assert_eq!(rest, [13, 4, 2]);
    }
}

/// Run by hand on this PC's own logs, with SHELLBAY_HOME set to an empty folder: cargo test --release real_logs -- --ignored --nocapture
#[test]
#[ignore]
fn real_logs() {
    assert!(std::env::var_os("SHELLBAY_HOME").is_some());
    for _ in 0..2 { let t = std::time::Instant::now(); look(); println!("{:?}", t.elapsed()); }
    let v = worked();
    for w in v["who"].as_array().unwrap() {
        let mut days: BTreeMap<i64, Sum> = BTreeMap::new();
        for h in w["hours"].as_array().unwrap() { let d = days.entry((h[0].as_i64().unwrap() - 5 * HOUR).div_euclid(24 * HOUR)).or_default(); for i in 0..4 { d[i] += h[i + 1].as_u64().unwrap() } }
        println!("{} {}", w["agent"], w["account"]);
        for (d, n) in days { println!("  {} {:.1} h, {} sent {} again {} written", d - days_now(), n[0] as f64 / HOUR as f64, n[1], n[2], n[3]) }
    }
}
#[cfg(test)]
fn days_now() -> i64 { (now() - 5 * HOUR).div_euclid(24 * HOUR) }
