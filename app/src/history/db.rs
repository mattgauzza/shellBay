//! The database of past sessions.
use rusqlite::{Connection, ErrorCode, Row, ToSql, types::ValueRef};
use serde_json::{Map, Value, json};
use std::{fs, path::Path};

pub type Fault = Box<dyn std::error::Error + Send + Sync>;
pub type Done<T> = Result<T, Fault>;

// "said" keeps its text, so a search can show the line that matched. "part" says which chat each row belongs to.
// "owner" is the moment or collection, "chat" the row of what was open.
// "ours" ran in shellBay. "copied" is how much of the chat's file is in its copy, "copy_size" how much of the copy is good.
const FIRST: &str = "
  CREATE TABLE chat (
    id INTEGER PRIMARY KEY, agent TEXT NOT NULL, chat_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', own_title INTEGER NOT NULL DEFAULT 0,
    cwd TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '', root TEXT NOT NULL DEFAULT '', asked TEXT NOT NULL DEFAULT '', first_asked TEXT NOT NULL DEFAULT '',
    began INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0, auto INTEGER NOT NULL DEFAULT 0,
    file TEXT NOT NULL DEFAULT '', read INTEGER NOT NULL DEFAULT 0, changed INTEGER NOT NULL DEFAULT 0, head BLOB NOT NULL DEFAULT x'',
    ours INTEGER NOT NULL DEFAULT 0, copied INTEGER NOT NULL DEFAULT 0, copy_size INTEGER NOT NULL DEFAULT 0, trimmed INTEGER NOT NULL DEFAULT 0, UNIQUE (agent, chat_id)
  );
  CREATE INDEX chat_last ON chat (last);
  CREATE TABLE part (id INTEGER PRIMARY KEY, chat INTEGER NOT NULL, who TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX part_chat ON part (chat);
  CREATE VIRTUAL TABLE said USING fts5 (text, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
  INSERT INTO said (said, rank) VALUES ('secure-delete', 1);
  CREATE TABLE setting (name TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE moment (id INTEGER PRIMARY KEY, at INTEGER NOT NULL);
  CREATE INDEX moment_at ON moment (at);
  CREATE TABLE moment_item (owner INTEGER NOT NULL, chat INTEGER NOT NULL, place INTEGER NOT NULL, PRIMARY KEY (owner, chat)) WITHOUT ROWID;
  CREATE INDEX moment_chat ON moment_item (chat);
  CREATE TABLE collection (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE collection_item (owner INTEGER NOT NULL, chat INTEGER NOT NULL, place INTEGER NOT NULL, PRIMARY KEY (owner, chat)) WITHOUT ROWID;
  CREATE INDEX collection_chat ON collection_item (chat);
  CREATE TABLE gone (agent TEXT NOT NULL, chat_id TEXT NOT NULL, PRIMARY KEY (agent, chat_id)) WITHOUT ROWID;
";
/// Each step takes a history from one version to the next. Never change one that was released: add another.
const STEPS: &[&str] = &[FIRST];

/// The failure's kind, when it came from the database.
pub fn kind(e: &Fault) -> Option<ErrorCode> { e.downcast_ref::<rusqlite::Error>().and_then(rusqlite::Error::sqlite_error_code) }

/// True when the file itself is bad. Being busy or out of space must not cost the history.
pub fn damaged(e: &Fault) -> bool { matches!(kind(e), Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt)) }

fn try_open(file: &Path) -> Done<(Connection, bool)> {
    let db = Connection::open(file)?;
    db.set_prepared_statement_cache_capacity(64);
    // what is deleted or written anew is overwritten, so nothing of a deleted chat stays in the file
    db.execute_batch("PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY")?;
    let version = db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
    if version > STEPS.len() { return Err("The history was saved by a newer version of shellBay".into()) }
    for (i, step) in STEPS.iter().enumerate().skip(version) { db.execute_batch(&format!("BEGIN; {step} PRAGMA user_version = {}; COMMIT", i + 1))? }
    db.query_row("SELECT count(*) FROM chat", [], |r| r.get::<_, i64>(0))?;
    Ok((db, version == 0))
}

/// Puts a damaged history under another name, with what belongs to it.
pub fn set_aside(file: &Path) -> Done<()> {
    let name = format!("{}.damaged-{}.db", file.file_stem().unwrap_or_default().to_string_lossy(), crate::base::now());
    for end in ["", "-wal", "-shm"] {
        let from = file.with_file_name(format!("{}{end}", file.file_name().unwrap_or_default().to_string_lossy()));
        if from.exists() { fs::rename(&from, file.with_file_name(format!("{name}{end}")))? }
    }
    Ok(())
}

/// Opens the history, and says whether it is a new one. A damaged one is set aside, never deleted, and a new one is started.
pub fn open_db(file: &Path) -> Done<(Connection, bool)> {
    if let Some(d) = file.parent() { fs::create_dir_all(d)? }
    match try_open(file) {
        Err(e) if damaged(&e) => { set_aside(file)?; try_open(file) }
        other => other,
    }
}

/// Runs "work" as one step: all of it is saved, or none.
pub fn together<T>(db: &Connection, work: impl FnOnce() -> Done<T>) -> Done<T> {
    db.execute_batch("BEGIN IMMEDIATE")?;
    let done = work().and_then(|r| { db.execute_batch("COMMIT")?; Ok(r) });
    if done.is_err() { let _ = db.execute_batch("ROLLBACK"); }
    done
}

pub fn run(db: &Connection, sql: &str, with: &[&dyn ToSql]) -> Done<usize> { Ok(db.prepare_cached(sql)?.execute(with)?) }

fn object(r: &Row, names: &[String]) -> rusqlite::Result<Value> {
    let mut m = Map::new();
    for (i, n) in names.iter().enumerate() {
        m.insert(n.clone(), match r.get_ref(i)? { ValueRef::Null | ValueRef::Blob(_) => Value::Null, ValueRef::Integer(n) => json!(n), ValueRef::Real(n) => json!(n), ValueRef::Text(t) => json!(String::from_utf8_lossy(t)) });
    }
    Ok(Value::Object(m))
}
/// Rows as objects, with the columns' names.
pub fn rows(db: &Connection, sql: &str, with: &[(&str, &dyn ToSql)]) -> Done<Vec<Value>> {
    let mut q = db.prepare_cached(sql)?;
    let names: Vec<String> = q.column_names().into_iter().map(str::to_owned).collect();
    Ok(q.query_map(with, |r| object(r, &names))?.collect::<Result<_, _>>()?)
}
