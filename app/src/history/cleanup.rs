//! Trims what was last used too long ago, and deletes what the person asks to.
use super::{copies::Copies, db::{Done, run, together}, importer::wipe, moments::Ref, settings::{self, APPROVED, CLEANED}};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::path::Path;

pub const DAY: i64 = 86_400_000;
/// Cleanup runs daily, so a longer gap means the clock moved or the PC was off for long. Both are worth asking about.
const GAP: i64 = 60 * DAY;

pub struct Due { id: i64, pub agent: String, pub chat_id: String }

/// Sessions that were last used too long ago. One in a collection, or whose only text is the agent's own file, is left.
pub fn due(db: &Connection, now: i64) -> Done<Vec<Due>> {
    let days = settings::keep_days(db)?;
    if days == 0 { return Ok(vec![]) }
    let mut q = db.prepare("SELECT id, agent, chat_id, file, copied FROM chat WHERE last > 0 AND last < ? AND trimmed = 0 AND id NOT IN (SELECT chat FROM collection_item)
        AND id NOT IN (SELECT chat FROM moment_item WHERE owner = (SELECT id FROM moment ORDER BY at DESC, id DESC LIMIT 1))")?;
    let old: Vec<(Due, String, i64)> = q.query_map([now - days * DAY], |r| Ok((Due { id: r.get(0)?, agent: r.get(1)?, chat_id: r.get(2)? }, r.get(3)?, r.get(4)?)))?.collect::<Result<_, _>>()?;
    Ok(old.into_iter().filter(|(_, file, copied)| *copied > 0 || file.is_empty() || !Path::new(file).exists()).map(|x| x.0).collect())
}

/// The daily cleanup. Gives what it is waiting for when it found something and wants an answer first.
pub fn daily(db: &Connection, copies: &Copies, now: i64) -> Done<Option<Value>> {
    let (list, cleaned) = (due(db, now)?, settings::get(db, CLEANED, 0)?);
    if !list.is_empty() {
        let all: i64 = db.query_row("SELECT count(*) FROM chat", [], |r| r.get(0))?;
        let why = if !settings::get(db, APPROVED, false)? { "first" } else if cleaned > 0 && (now < cleaned - DAY || now > cleaned + GAP) { "clock" } else if list.len() as i64 * 10 > all { "many" } else { "" };
        if !why.is_empty() { return Ok(Some(json!({ "count": list.len(), "why": why }))) }
        trim(db, copies, &list)?;
    }
    settings::set(db, CLEANED, now)?;
    Ok(None)
}

/// The person said yes.
pub fn clean_now(db: &Connection, copies: &Copies, now: i64) -> Done<usize> {
    let list = due(db, now)?;
    trim(db, copies, &list)?;
    settings::set(db, APPROVED, true)?;
    settings::set(db, CLEANED, now)?;
    Ok(list.len())
}

fn is_agent(name: &str) -> bool { name != "command" && name != "shell" }
/// Leaves the title, folder and dates.
fn trim(db: &Connection, copies: &Copies, list: &[Due]) -> Done<()> {
    for c in list {
        together(db, || {
            wipe(db, c.id)?;
            run(db, "UPDATE chat SET trimmed = 1, copied = 0, copy_size = 0, asked = CASE WHEN agent IN ('command', 'shell') THEN asked ELSE '' END, first_asked = '', title = CASE WHEN title = '' THEN substr(first_asked, 1, 80) ELSE title END WHERE id = ?", &[&c.id])
        })?;
        if is_agent(&c.agent) { copies.drop(&c.agent, &c.chat_id)? }
    }
    Ok(())
}

/// Deletes a session from everything shellBay keeps. Only its ID is remembered, so it is not read in again.
pub fn remove(db: &Connection, copies: &Copies, (agent, chat): &Ref) -> Done<()> {
    let Some(id) = db.query_row("SELECT id FROM chat WHERE agent = ? AND chat_id = ?", [agent, chat], |r| r.get::<_, i64>(0)).optional()? else { return Ok(()) };
    if is_agent(agent) { copies.drop(agent, chat)? }
    db.execute_batch("PRAGMA secure_delete = ON")?; // overwrite it, not only forget where it was
    let done = together(db, || {
        wipe(db, id)?;
        for t in ["moment", "collection"] { run(db, &format!("DELETE FROM {t}_item WHERE chat = ?"), &[&id])?; }
        run(db, "DELETE FROM moment WHERE id NOT IN (SELECT owner FROM moment_item)", &[])?;
        run(db, "DELETE FROM chat WHERE id = ?", &[&id])?;
        run(db, "INSERT OR IGNORE INTO gone (agent, chat_id) VALUES (?, ?)", &[agent, chat])
    });
    let _ = db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA secure_delete = OFF");
    done.map(|_| ())
}
