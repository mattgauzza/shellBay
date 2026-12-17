//! A chat as something to read, from the agent's file or from shellBay's copy.
use super::{copies::Copies, db::Done};
use crate::base::{home::homes, logs::{Fact, lines_of, log_of}, types::Agent};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::{fs::File, io::{Read, Seek, SeekFrom}, path::PathBuf};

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

/// Goes back from the end until there is enough to show.
fn back(agent: Agent, end: u64, mut read: impl FnMut(u64, u64) -> Done<Vec<u8>>) -> Done<Value> {
    let (mut step, mut from) = (PAGE, end);
    loop {
        from = from.saturating_sub(step);
        let bytes = read(from, end)?;
        // the first line is whole only at the beginning of the chat
        let skip = if from == 0 { Some(0) } else { bytes.iter().position(|b| *b == b'\n').map(|i| i + 1) };
        let said: Vec<Value> = skip.map_or(vec![], |s| String::from_utf8_lossy(&bytes[s..]).lines().flat_map(|l| lines_of(agent, l)).filter_map(|f| match f { Fact::Said { who, text, at } => Some(json!({ "who": who.name(), "text": text, "at": at })), Fact::Heard { from, text, at } => Some(json!({ "who": "other", "from": from, "text": text, "at": at })), _ => None }).collect());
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
