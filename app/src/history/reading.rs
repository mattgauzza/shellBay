//! A chat as something to read, from the agent's file or from shellBay's copy.
use super::{copies::Copies, db::Done, shown};
use crate::base::{home::homes, logs::{Fact, Who, lines_of, log_of}, types::Agent};
use crate::re;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::{collections::HashMap, fs::File, io::{Read, Seek, SeekFrom}, path::PathBuf};

const PAGE: u64 = 1 << 20;
const FEW: usize = 40;
const MOST_COPY: u64 = 400 << 20;

/// The part of a chat that ends before "upto", and where that part begins. Zero is the beginning of the chat.
pub fn page(db: &Connection, copies: &Copies, agent: Agent, chat: &str, upto: Option<u64>) -> Done<Value> {
    let known: Option<(String, i64)> = db.query_row("SELECT file, copy_size FROM chat WHERE agent = ? AND chat_id = ?", [agent.name(), chat], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let file = known.as_ref().map(|k| PathBuf::from(&k.0)).filter(|f| f.is_file()).or_else(|| log_of(agent, chat, &homes()));
    if let Some(f) = file {
        let mut f = File::open(f)?;
        let size = f.metadata()?.len();
        return back(agent, upto.unwrap_or(size).min(size), |from, to| { let mut b = vec![]; f.seek(SeekFrom::Start(from))?; f.by_ref().take(to - from).read_to_end(&mut b)?; Ok(b) });
    }
    let Some((_, size)) = known.filter(|k| k.1 > 0) else { return Err("The text of this chat is gone. Its agent deleted it, and shellBay has no copy.".into()) };
    let mut all = vec![];
    zstd::Decoder::new(File::open(copies.path(agent.name(), chat)?)?.take(size as u64))?.take(MOST_COPY).read_to_end(&mut all)?;
    let end = all.len() as u64;
    back(agent, upto.unwrap_or(end).min(end), |from, to| Ok(all[from as usize..to as usize].to_vec()))
}

/// The same for an agent that a Claude chat started.
pub fn helper(chat: &str, id: &str, upto: Option<u64>) -> Done<Value> {
    let mut f = File::open(crate::window::helpers::claude_log(chat, id, &homes()).ok_or("What this agent did is not there anymore")?)?;
    let size = f.metadata()?.len();
    back(Agent::Claude, upto.unwrap_or(size).min(size), |from, to| {
        let mut b = vec![];
        f.seek(SeekFrom::Start(from))?; f.by_ref().take(to - from).read_to_end(&mut b)?;
        // here its task counts as something that was asked. The length must stay the same.
        let mark = b"\"isSidechain\":true";
        let mut i = 0;
        while let Some(n) = b[i..].windows(mark.len()).position(|w| w == mark) { b[i + n..i + n + mark.len()].copy_from_slice(b"\"isSidechain\":null"); i += n + mark.len() }
        Ok(b)
    })
}

const MOST_PRINTED: usize = 4000;
/// What was said, with what each command is for and what it printed. Only for reading: the history keeps neither.
pub(super) fn said_in(agent: Agent, text: &str) -> Vec<Value> {
    let (mut out, mut ran, mut writes) = (Vec::<Value>::new(), HashMap::<String, usize>::new(), HashMap::new());
    for line in text.lines() {
        let (mut here, mut files, from) = (vec![], vec![], out.len());
        for f in lines_of(agent, line) {
            match f {
                Fact::Said { who, text, at } => { if who == Who::Ran { here.push(out.len()) } if who == Who::File { files.push(out.len()) } out.push(json!({ "who": who.name(), "text": text, "at": at })) }
                Fact::Heard { from, text, at } => out.push(json!({ "who": "other", "from": from, "text": text, "at": at })),
                Fact::Picture { path, at } => out.push(json!({ "who": "you", "text": "", "picture": path, "at": at })),
                _ => {}
            }
        }
        if shown::may_show(agent, line) { shown::add(agent, line, &mut out, from, &files, &mut writes) }
        // what a command run in Claude's shell mode printed comes in a line of its own after it
        if agent == Agent::Claude && line.contains("<bash-std") {
            let printed = serde_json::from_str::<Value>(line).ok().and_then(|m| m["message"]["content"].as_str().map(|t| re!(r"(?s)<bash-std(?:out|err)>(.*?)</bash-std(?:out|err)>").captures_iter(t).filter_map(|c| c.ok()).map(|c| c[1].trim().to_owned()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n")));
            if let (Some(p), Some(last)) = (printed.filter(|p| !p.is_empty()), out.last_mut().filter(|l| l["who"] == "you" && l["text"].as_str().is_some_and(|t| t.starts_with('!')))) {
                let p = re!(r"\x1b\[[0-?]*[ -/]*[@-~]").replace_all(&p, "");
                let more = p.chars().count() > MOST_PRINTED;
                last["printed"] = format!("{}{}", p.chars().take(MOST_PRINTED).collect::<String>(), if more { "\n…" } else { "" }).into();
            }
            continue;
        }
        let answers = ["\"tool_result\"", "_call_output\"", "\"tool.execution_complete\""].iter().any(|k| line.contains(k));
        if here.is_empty() && !answers { continue }
        let Ok(m) = serde_json::from_str::<Value>(line) else { continue };
        let (p, d) = (&m["payload"], &m["data"]);
        let blocks = m["message"]["content"].as_array().map_or(&[][..], |a| a);
        // the commands of one line are in the order they were read in
        let asked: Vec<(&Value, &Value, &Value)> = match agent {
            Agent::Claude => blocks.iter().filter(|b| b["type"] == "tool_use" && (b["name"] == "Bash" || b["name"] == "PowerShell") && b["input"]["command"].as_str().is_some_and(|c| !c.trim().is_empty())).map(|b| (&b["id"], &b["name"], &b["input"]["description"])).collect(),
            Agent::Copilot => vec![(&d["toolCallId"], &Value::Null, &d["arguments"]["description"])],
            _ => vec![(&p["call_id"], &Value::Null, &Value::Null)],
        };
        for (i, (id, tool, about)) in here.into_iter().zip(asked) {
            for (k, v) in [("tool", tool), ("about", about)] { if let Some(t) = v.as_str().filter(|t| !t.is_empty()) { out[i][k] = t.chars().take(300).collect::<String>().into() } }
            if let Some(id) = id.as_str() { ran.insert(id.into(), i); }
        }
        if !answers { continue }
        let told: Vec<(&Value, &Value)> = match agent { Agent::Claude => blocks.iter().filter(|b| b["type"] == "tool_result").map(|b| (&b["tool_use_id"], &b["content"])).collect(), Agent::Copilot => vec![(&d["toolCallId"], &d["result"]["content"])], _ => vec![(&p["call_id"], &p["output"])] };
        for (id, what) in told {
            let Some(i) = id.as_str().and_then(|i| ran.get(i)) else { continue };
            let text = what.as_str().map(str::to_owned).unwrap_or_else(|| what.as_array().into_iter().flatten().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"));
            let text = re!(r"\x1b\[[0-?]*[ -/]*[@-~]").replace_all(&text, "");
            let text = text.split_once("Output:\n").filter(|_| agent == Agent::Codex).map_or(text.as_ref(), |t| t.1).trim();
            if !text.is_empty() { let more = text.chars().count() > MOST_PRINTED; out[*i]["printed"] = format!("{}{}", text.chars().take(MOST_PRINTED).collect::<String>(), if more { "\n…" } else { "" }).into() }
        }
    }
    out
}

/// Goes back from the end until there is enough to show.
fn back(agent: Agent, end: u64, mut read: impl FnMut(u64, u64) -> Done<Vec<u8>>) -> Done<Value> {
    let (mut step, mut from) = (PAGE, end);
    loop {
        from = from.saturating_sub(step);
        let bytes = read(from, end)?;
        // the first line is whole only at the beginning of the chat
        let skip = if from == 0 { Some(0) } else { bytes.iter().position(|b| *b == b'\n').map(|i| i + 1) };
        let said: Vec<Value> = skip.map_or(vec![], |s| said_in(agent, &String::from_utf8_lossy(&bytes[s..])));
        if from == 0 || said.len() >= FEW || step > 64 * PAGE { return Ok(json!({ "said": said, "from": from + skip.unwrap_or(0) as u64 })) }
        step *= 4;
    }
}

#[test]
fn a_chat_is_read_from_its_end_backward() {
    let all: Vec<u8> = (0..100_000).flat_map(|i| format!("{{\"type\":\"user\",\"message\":{{\"content\":\"line {i}\"}}}}\n").into_bytes()).collect();
    let (mut end, mut seen) = (all.len() as u64, vec![]);
    while end > 0 {
        let p = back(Agent::Claude, end, |a, b| Ok(all[a as usize..b as usize].to_vec())).unwrap();
        let part: Vec<String> = p["said"].as_array().unwrap().iter().map(|s| s["text"].as_str().unwrap().to_owned()).collect();
        seen.splice(0..0, part);
        end = p["from"].as_u64().unwrap();
    }
    assert_eq!(seen.len(), 100_000);
    assert!(seen.iter().enumerate().all(|(i, s)| *s == format!("line {i}")), "nothing is lost or doubled between parts");
}

#[test]
fn a_command_has_its_purpose_and_what_it_printed() {
    let log = [
        r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Looking"},{"type":"tool_use","id":"a","name":"Bash","input":{"command":"npm test","description":"Run the tests"}},{"type":"tool_use","id":"b","name":"PowerShell","input":{"command":"Get-Date"}}]}}"#,
        r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"b","content":[{"type":"text","text":"today"}]},{"type":"tool_result","tool_use_id":"a","content":"\u001b[32m4 passed\u001b[0m"}]}}"#,
    ].join("\n");
    let l = said_in(Agent::Claude, &log);
    assert_eq!(l.len(), 3);
    assert_eq!((&l[1]["tool"], &l[1]["about"], &l[1]["printed"]), (&json!("Bash"), &json!("Run the tests"), &json!("4 passed")));
    assert_eq!((&l[2]["tool"], &l[2]["printed"]), (&json!("PowerShell"), &json!("today")));
    let codex = [r#"{"type":"response_item","payload":{"type":"function_call","call_id":"c","arguments":"{\"cmd\":\"ls\"}"}}"#, r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"c","output":"Wall time 1 s\nOutput:\na.txt\n"}}"#].join("\n");
    assert_eq!(said_in(Agent::Codex, &codex)[0]["printed"], "a.txt");
}

#[test]
fn a_command_you_ran_with_an_exclamation_mark_shows_with_what_it_printed() {
    let log = [
        r#"{"type":"user","message":{"role":"user","content":"<bash-input>gcloud auth login</bash-input>"}}"#,
        r#"{"type":"user","message":{"role":"user","content":"<bash-stdout>Go to this link to sign in:\nhttps://accounts.example/x</bash-stdout><bash-stderr>Waiting</bash-stderr>"}}"#,
    ].join("\n");
    let l = said_in(Agent::Claude, &log);
    assert_eq!(l.len(), 1);
    assert_eq!((&l[0]["who"], &l[0]["text"], &l[0]["printed"]), (&json!("you"), &json!("!gcloud auth login"), &json!("Go to this link to sign in:\nhttps://accounts.example/x\nWaiting")));
}
