use super::db::{Done, run};
use rusqlite::{Connection, OptionalExtension};
use serde::{Serialize, de::DeserializeOwned};

/// How long whole sessions are kept after their last use, in days. 0 is forever.
pub const KEEP: &str = "keepDays";
/// The person has agreed to a cleanup with this limit.
pub const APPROVED: &str = "approved";
/// When cleanup last ran.
pub const CLEANED: &str = "cleaned";
/// Projects whose text is not saved, by folder in lowercase.
pub const OFF: &str = "off";

pub fn get<T: DeserializeOwned>(db: &Connection, name: &str, otherwise: T) -> Done<T> {
    let text: Option<String> = db.query_row("SELECT value FROM setting WHERE name = ?", [name], |r| r.get(0)).optional()?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(otherwise))
}
pub fn set(db: &Connection, name: &str, value: impl Serialize) -> Done<()> {
    run(db, "INSERT INTO setting (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value", &[&name, &serde_json::to_string(&value)?]).map(|_| ())
}
pub fn keep_days(db: &Connection) -> Done<i64> { get(db, KEEP, 365) }
pub fn off(db: &Connection) -> Done<Vec<String>> { get(db, OFF, vec![]) }

/// Turns saving off or on for a project. When it is on again, its chats are read from the start.
pub fn set_off(db: &Connection, root: &str, is_off: bool) -> Done<()> {
    let (key, mut list) = (root.to_lowercase(), off(db)?);
    if list.contains(&key) == is_off { return Ok(()) }
    if is_off { list.push(key) } else {
        list.retain(|r| *r != key);
        run(db, "UPDATE chat SET changed = 0, trimmed = 1 WHERE lower(root) = ?", &[&key])?;
    }
    set(db, OFF, list)
}
