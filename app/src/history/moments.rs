//! What was open when, and the sets of sessions that were given a name.
use super::{db::{Done, rows, run, together}, search::COLUMNS};
use crate::base::{text::clean_line, types::{Session, TitleBy}};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};

pub type Ref = (String, String);

/// The row for a session, made if the agent's own files have not been read yet. Call it inside together().
fn row_of(db: &Connection, s: &Session) -> Done<i64> {
    let (chat, agent) = (s.agent.chats(), s.agent.name());
    let key = if chat { s.chat_id.as_deref().unwrap_or("") } else { &s.id };
    let id = match db.prepare_cached("SELECT id FROM chat WHERE agent = ? AND chat_id = ?")?.query_row([agent, key], |r| r.get(0)).optional()? {
        Some(id) => id,
        None => {
            run(db, "INSERT INTO chat (agent, chat_id, title, cwd, project, root) VALUES (?, ?, ?, ?, ?, ?)", &[&agent, &key, &s.title, &s.cwd, &s.project, &s.project_root])?;
            let id = db.last_insert_rowid();
            if !chat && !s.command.is_empty() { say(db, id, "ran", s.created_at, &s.command)? }
            id
        }
    };
    if !chat {
        run(db, "UPDATE chat SET title = ?, cwd = ?, project = ?, root = ?, asked = ?, first_asked = ?, began = ?, last = ?, turns = 1 WHERE id = ?", &[&s.title, &s.cwd, &s.project, &s.project_root, &s.command, &s.command, &s.created_at, &s.ended_at.unwrap_or(s.created_at), &id])?;
    } else {
        if s.title_by == TitleBy::User { run(db, "UPDATE chat SET title = ?, own_title = 1 WHERE id = ?", &[&s.title, &id])?; }
        run(db, "UPDATE chat SET ours = 1 WHERE id = ? AND ours = 0", &[&id])?;
    }
    // it was deleted here once, and is used here again
    run(db, "DELETE FROM gone WHERE agent = ? AND chat_id = ?", &[&agent, &key])?;
    Ok(id)
}
pub fn say(db: &Connection, chat: i64, who: &str, at: i64, text: &str) -> Done<()> {
    run(db, "INSERT INTO part (chat, who, at) VALUES (?, ?, ?)", &[&chat, &who, &at])?;
    run(db, "INSERT INTO said (rowid, text) VALUES (?, ?)", &[&db.last_insert_rowid(), &text]).map(|_| ())
}

/// Records what shellBay itself knows: commands that were run, and names the person gave.
pub fn note(db: &Connection, s: &Session) -> Done<()> {
    if s.agent.chats() && (s.chat_id.is_none() || !(s.title_by == TitleBy::User || s.started)) { return Ok(()) }
    together(db, || row_of(db, s)).map(|_| ())
}

/// Agents that have not been asked anything yet have nothing to go back to.
fn worth(s: &Session) -> bool { s.open && (!s.agent.chats() || (s.chat_id.is_some() && s.started)) }

/// Records what is open, if that changed. Only references are kept, so a moment is tiny.
pub fn take_moment<'a>(db: &Connection, sessions: impl IntoIterator<Item = &'a Session>, at: i64) -> Done<bool> {
    let mut open: Vec<&Session> = sessions.into_iter().filter(|s| worth(s)).collect();
    if open.is_empty() { return Ok(false) }
    open.sort_by_key(|s| s.order);
    together(db, || {
        let mut now = vec![];
        for s in open { let r = row_of(db, s)?; if !now.contains(&r) { now.push(r) } }
        let was: Vec<i64> = db.prepare_cached("SELECT chat FROM moment_item WHERE owner = (SELECT id FROM moment ORDER BY at DESC, id DESC LIMIT 1)")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        if was.len() == now.len() && now.iter().all(|r| was.contains(r)) { return Ok(false) }
        run(db, "INSERT INTO moment (at) VALUES (?)", &[&at])?;
        put(db, "moment", db.last_insert_rowid(), &now)?;
        Ok(true)
    })
}
fn put(db: &Connection, table: &str, owner: i64, chats: &[i64]) -> Done<()> {
    for c in chats { run(db, &format!("INSERT OR IGNORE INTO {table}_item (owner, chat, place) VALUES (?1, ?2, (SELECT coalesce(max(place), 0) + 1 FROM {table}_item WHERE owner = ?1))"), &[&owner, c])?; }
    Ok(())
}
fn with_items(db: &Connection, table: &str, mut list: Vec<Value>) -> Done<Vec<Value>> {
    for m in &mut list { m["items"] = json!(rows(db, &format!("SELECT {COLUMNS} FROM {table}_item i JOIN chat c ON c.id = i.chat WHERE i.owner = :owner ORDER BY i.place"), &[(":owner", &m["id"].as_i64())])?) }
    Ok(list)
}

pub fn moments(db: &Connection, limit: i64, before: Option<i64>) -> Done<Vec<Value>> {
    with_items(db, "moment", rows(db, "SELECT id, at FROM moment WHERE at < :before ORDER BY at DESC, id DESC LIMIT :limit", &[(":before", &before.unwrap_or(i64::MAX)), (":limit", &limit)])?)
}
pub fn collections(db: &Connection) -> Done<Vec<Value>> { with_items(db, "collection", rows(db, "SELECT id, name FROM collection ORDER BY name COLLATE NOCASE", &[])?) }

fn ids(db: &Connection, refs: &[Ref]) -> Done<Vec<i64>> {
    let mut find = db.prepare_cached("SELECT id FROM chat WHERE agent = ? AND chat_id = ?")?;
    let mut out = vec![];
    for r in refs { out.extend(find.query_row([&r.0, &r.1], |r| r.get::<_, i64>(0)).optional()?) }
    Ok(out)
}
fn name_for(db: &Connection, text: &str, own: i64) -> Done<String> {
    let name = clean_line(text, 80);
    if name.is_empty() { return Err("Give it a name".into()) }
    if db.prepare("SELECT 1 FROM collection WHERE name = ? COLLATE NOCASE AND id <> ?")?.exists((&name, own))? { return Err("There is already a collection with that name".into()) }
    Ok(name)
}
pub fn save_collection(db: &Connection, name: &str, refs: &[Ref]) -> Done<i64> {
    together(db, || {
        run(db, "INSERT INTO collection (name) VALUES (?)", &[&name_for(db, name, -1)?])?;
        let id = db.last_insert_rowid();
        put(db, "collection", id, &ids(db, refs)?)?;
        Ok(id)
    })
}
pub fn rename_collection(db: &Connection, id: i64, name: &str) -> Done<()> { run(db, "UPDATE collection SET name = ? WHERE id = ?", &[&name_for(db, name, id)?, &id]).map(|_| ()) }
pub fn add_to(db: &Connection, id: i64, refs: &[Ref]) -> Done<()> {
    together(db, || if db.prepare("SELECT 1 FROM collection WHERE id = ?")?.exists([id])? { put(db, "collection", id, &ids(db, refs)?) } else { Ok(()) })
}
pub fn drop_from(db: &Connection, id: i64, r: &Ref) -> Done<()> { run(db, "DELETE FROM collection_item WHERE owner = ? AND chat IN (SELECT id FROM chat WHERE agent = ? AND chat_id = ?)", &[&id, &r.0, &r.1]).map(|_| ()) }
pub fn drop_collection(db: &Connection, id: i64) -> Done<()> {
    together(db, || { run(db, "DELETE FROM collection_item WHERE owner = ?", &[&id])?; run(db, "DELETE FROM collection WHERE id = ?", &[&id]) }).map(|_| ())
}
