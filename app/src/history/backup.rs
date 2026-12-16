//! A daily copy of everything that cannot be read again from the agents' files.
use super::{db::{Done, rows, run, together}, moments::say};
use crate::base::home::write_whole;
use rusqlite::{Connection, types::Value as Sql};
use serde_json::{Map, Value, json};
use std::{fs, path::Path};

const KEPT: usize = 7;
const CHAT: &[&str] = &["agent", "chat_id", "title", "own_title", "cwd", "project", "root", "asked", "began", "last", "turns", "trimmed", "ours", "file", "copied", "copy_size"];
const PARTS: &[(&str, &str)] = &[
    // commands, names people gave, and what is left of trimmed sessions, chats there is a copy of, and whatever a moment or collection points to
    ("chat", "SELECT agent, chat_id, title, own_title, cwd, project, root, CASE WHEN agent IN ('command', 'shell') THEN asked ELSE '' END AS asked, began, last, turns, trimmed, ours, file, copied, copy_size FROM chat WHERE agent IN ('command', 'shell') OR own_title = 1 OR trimmed = 1 OR copied > 0 OR id IN (SELECT chat FROM moment_item UNION SELECT chat FROM collection_item)"),
    ("moment", "SELECT id, at FROM moment"), ("collection", "SELECT id, name FROM collection"), ("setting", "SELECT name, value FROM setting"), ("gone", "SELECT agent, chat_id FROM gone"),
    ("moment_item", "SELECT owner, agent, chat_id, place FROM moment_item JOIN chat ON chat.id = chat"), ("collection_item", "SELECT owner, agent, chat_id, place FROM collection_item JOIN chat ON chat.id = chat"),
];

/// The days there is a backup of, the latest first.
fn list(dir: &Path) -> Vec<String> {
    let mut all: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| { let n = e.file_name().into_string().ok()?.strip_suffix(".json")?.to_owned(); (n.len() == 10 && n.chars().all(|c| c.is_ascii_digit() || c == '-')).then_some(n) }).collect();
    all.sort();
    all.reverse();
    all
}
pub fn last(dir: &Path) -> Option<String> { list(dir).into_iter().next() }

/// Writes the day's backup, unless it is there. True when it was written. The latest seven are kept.
pub fn backup(db: &Connection, dir: &Path, now: i64) -> Done<bool> {
    let day: String = db.query_row("SELECT date(? / 1000, 'unixepoch')", [now], |r| r.get(0))?;
    let file = dir.join(format!("{day}.json"));
    if file.exists() { return Ok(false) }
    fs::create_dir_all(dir)?;
    let mut all = Map::new();
    for (name, sql) in PARTS { all.insert((*name).into(), json!(rows(db, sql, &[])?)); }
    write_whole(&file, &Value::Object(all).to_string())?;
    for old in list(dir).iter().skip(KEPT) { fs::remove_file(dir.join(format!("{old}.json")))? }
    Ok(true)
}

fn sql(v: &Value) -> Sql {
    match v { Value::String(s) => Sql::Text(s.clone()), Value::Number(n) => n.as_i64().map_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.)), Sql::Integer), Value::Bool(b) => Sql::Integer(*b as i64), _ => Sql::Null }
}
fn part<'a>(all: &'a Value, name: &str) -> Done<&'a Vec<Value>> { all[name].as_array().ok_or_else(|| "The backup is not whole".into()) }
fn fill(db: &Connection, all: &Value) -> Done<()> {
    let tables: [(&str, &[&str]); 5] = [("chat", CHAT), ("moment", &["id", "at"]), ("collection", &["id", "name"]), ("setting", &["name", "value"]), ("gone", &["agent", "chat_id"])];
    for (table, names) in tables {
        let text = format!("INSERT OR REPLACE INTO {table} ({}) VALUES ({})", names.join(", "), vec!["?"; names.len()].join(", "));
        for r in part(all, table)? { db.prepare_cached(&text)?.execute(rusqlite::params_from_iter(names.iter().map(|n| sql(&r[*n]))))?; }
    }
    for t in ["moment_item", "collection_item"] {
        let text = format!("INSERT OR IGNORE INTO {t} (owner, chat, place) SELECT ?, id, ? FROM chat WHERE agent = ? AND chat_id = ?");
        for r in part(all, t)? { db.prepare_cached(&text)?.execute([sql(&r["owner"]), sql(&r["place"]), sql(&r["agent"]), sql(&r["chat_id"])])?; }
    }
    // commands can be searched for again, and chats are read from the start
    let ran: Vec<(i64, String, i64)> = db.prepare("SELECT id, asked, began FROM chat WHERE agent IN ('command', 'shell') AND trimmed = 0 AND asked <> ''")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
    for (id, asked, began) in ran { say(db, id, "ran", began, &asked)? }
    let chats: Vec<(i64, String, i64)> = db.prepare("SELECT id, file, copied FROM chat WHERE agent NOT IN ('command', 'shell') AND trimmed = 0")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
    // one the agent deleted cannot be read again, but its copy can still be put back
    for (id, file, copied) in chats { if copied == 0 || Path::new(&file).exists() { run(db, "UPDATE chat SET turns = 0, copied = 0, copy_size = 0 WHERE id = ?", &[&id])?; } }
    Ok(())
}

/// Fills a new history from the latest backup that can be read.
pub fn restore(db: &Connection, dir: &Path) -> bool {
    list(dir).iter().any(|day| {
        let all = fs::read_to_string(dir.join(format!("{day}.json"))).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
        all.is_some_and(|all| together(db, || fill(db, &all)).is_ok())
    })
}
