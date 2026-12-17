//! Reads the agents' own chat files into the history. It never changes them.
use super::{db::{Done, kind, run, together}, moments::say, settings};
use crate::base::{asked::files_under, home::Homes, logs::{Fact, Who, lines_of}, project::project_of, text::{clean_line, is_chat_id}, types::Agent};
use rusqlite::{Connection, ErrorCode, OptionalExtension, named_params};
use std::{collections::{HashMap, HashSet}, fs, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, time::{Duration, UNIX_EPOCH}};

const PIECE: u64 = 1 << 20;
const LINE_MOST: usize = 64 << 20;
const HEAD: u64 = 200;

struct ChatFile { agent: Agent, chat_id: String, file: PathBuf, changed: i64 }
pub struct Options<'a> {
    /// Says when to stop. What was read is kept, and the next import goes on from there.
    pub stop: &'a dyn Fn() -> bool,
    /// Waits between pieces, so other programs go first.
    pub pause: Duration,
    pub progress: &'a dyn Fn(usize, usize),
}
#[derive(Default, Debug, PartialEq)]
pub struct Tally { pub files: usize, pub failed: usize }

/// When a file was last written to, in microseconds.
fn changed(f: &Path) -> Option<i64> { Some(fs::metadata(f).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_micros() as i64) }
fn dirs(d: &Path) -> Vec<PathBuf> { fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect() }
fn name(f: &Path) -> &str { f.file_name().and_then(|n| n.to_str()).unwrap_or("") }

/// Every chat file the agents have, the most recent first.
fn chat_files(at: &Homes) -> Vec<ChatFile> {
    let mut out = vec![];
    let mut add = |agent, id: &str, file: PathBuf| if is_chat_id(id) && let Some(changed) = changed(&file) { out.push(ChatFile { agent, chat_id: id.into(), file, changed }) };
    let mut seen = HashSet::new(); // a chat that was copied to another account counts once
    for f in at.claudes().flat_map(|c| dirs(&c.join("projects"))).flat_map(|d| dirs(&d)) { if let Some(id) = name(&f).strip_suffix(".jsonl") && seen.insert(id.to_owned()) { add(Agent::Claude, &id.to_owned(), f) } }
    let mut codex = vec![];
    files_under(&at.codex.join("sessions"), &|n: &str| n.ends_with(".jsonl"), &mut codex);
    for f in codex { let n = name(&f).trim_end_matches(".jsonl").to_owned(); if let Some(id) = n.len().checked_sub(36).and_then(|i| n.get(i..)) { add(Agent::Codex, id, f) } }
    for d in dirs(&at.copilot.join("session-state")) { add(Agent::Copilot, &name(&d).to_owned(), d.join("events.jsonl")) }
    out.sort_by_key(|f| std::cmp::Reverse(f.changed));
    out
}

/// Names that Codex keeps outside its chat files.
fn codex_names(at: &Homes) -> HashMap<String, String> {
    fs::read_to_string(at.codex.join("session_index.jsonl")).unwrap_or_default().lines().filter_map(|l| { let m: serde_json::Value = serde_json::from_str(l).ok()?; Some((m["id"].as_str()?.to_owned(), m["thread_name"].as_str()?.to_owned())) }).collect()
}
fn copilot_name(file: &Path) -> String {
    let yaml = fs::read_to_string(file.with_file_name("workspace.yaml")).unwrap_or_default();
    let n = yaml.lines().find_map(|l| l.strip_prefix("name:")).unwrap_or("").trim();
    ['\'', '"'].iter().find_map(|q| n.strip_prefix(*q)?.strip_suffix(*q)).unwrap_or(n).to_owned()
}
/// Copilot does not mark chats started by scripts. Those have the whole request as their name, or run in the Windows folder.
fn scripted(name: &str, cwd: &str) -> bool {
    name.chars().count() > 60 || cwd.to_lowercase().starts_with(&std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()).to_lowercase())
}

struct Known { id: i64, read: u64, changed: i64, head: Vec<u8>, cwd: String, trimmed: bool }

/// Reads what is new in a chat that was read before. Gives its latest request when that changed.
pub fn again(db: &Connection, agent: Agent, chat: &str, o: &Options) -> Done<Option<String>> {
    let row = || db.prepare_cached("SELECT file, asked FROM chat WHERE agent = ? AND chat_id = ?")?.query_row([agent.name(), chat], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).optional();
    let Some((file, was)) = row()? else { return Ok(None) };
    let file = PathBuf::from(file);
    let Some(changed) = changed(&file) else { return Ok(None) };
    read_file(db, &ChatFile { agent, chat_id: chat.into(), file, changed }, "", &settings::off(db)?, o)?;
    Ok(row()?.map(|r| r.1).filter(|a| *a != was))
}

/// Reads what is new in one file. False when there was nothing.
fn read_file(db: &Connection, f: &ChatFile, named: &str, off: &[String], o: &Options) -> Done<bool> {
    let known = db.prepare_cached("SELECT id, read, changed, head, cwd, trimmed FROM chat WHERE agent = ? AND chat_id = ?")?
        .query_row([f.agent.name(), &f.chat_id], |r| Ok(Known { id: r.get(0)?, read: r.get::<_, i64>(1)? as u64, changed: r.get(2)?, head: r.get(3)?, cwd: r.get(4)?, trimmed: r.get(5)? })).optional()?;
    // the time alone is not enough: something can be added in the same tick of the clock
    let same = known.as_ref().is_some_and(|c| c.changed == f.changed);
    if same && known.as_ref().is_some_and(|c| c.trimmed || fs::metadata(&f.file).is_ok_and(|m| m.len() == c.read)) { return Ok(false) }
    let mut h = fs::File::open(&f.file)?;
    let (size, mut head, path) = (h.metadata()?.len(), vec![], f.file.display().to_string());
    h.by_ref().take(HEAD).read_to_end(&mut head)?;
    let (id, mut at, mut cwd) = match known {
        None => { run(db, "INSERT INTO chat (agent, chat_id, file) VALUES (?, ?, ?)", &[&f.agent.name(), &f.chat_id, &path])?; (db.last_insert_rowid(), 0, String::new()) }
        // trimmed and used again, shorter, or beginning differently, means it is another file now
        Some(c) if c.trimmed || size < c.read || !head.starts_with(&c.head[..c.head.len().min(head.len())]) => {
            together(db, || {
                wipe(db, c.id)?;
                run(db, "UPDATE chat SET read = 0, began = 0, last = 0, turns = 0, asked = '', first_asked = '', title = CASE WHEN own_title = 1 THEN title ELSE '' END, auto = 0, cwd = '', copied = 0, trimmed = 0 WHERE id = ?", &[&c.id])
            })?;
            (c.id, 0, String::new())
        }
        Some(c) => (c.id, c.read, c.cwd),
    };
    let start = at;
    let mark = |at: u64, changed: i64| run(db, "UPDATE chat SET read = ?, changed = ?, head = ?, file = ? WHERE id = ?", &[&(at as i64), &changed, &head, &path, &id]);
    h.seek(SeekFrom::Start(at))?;
    // "held" begins at "at"
    let (mut held, mut skipping): (Vec<u8>, bool) = (vec![], false);
    while at + (held.len() as u64) < size {
        if (o.stop)() { return Ok(true) }
        let had = held.len();
        if h.by_ref().take(PIECE).read_to_end(&mut held)? == 0 { break }
        let Some(end) = held[had..].iter().rposition(|b| *b == b'\n').map(|i| i + had) else {
            // one line longer than anything worth reading: move past it instead of holding it in memory
            if held.len() > LINE_MOST { at += held.len() as u64; held.clear(); skipping = true }
            continue;
        };
        let facts: Vec<Fact> = String::from_utf8_lossy(&held[..end]).split('\n').skip(std::mem::take(&mut skipping) as usize).flat_map(|l| lines_of(f.agent, l)).collect();
        at += end as u64 + 1;
        held.drain(..=end);
        together(db, || { take(db, id, facts, &mut cwd, off)?; mark(at, 0) })?;
        std::thread::sleep(o.pause);
    }
    together(db, || {
        if !named.is_empty() { title(db, id, named, false)? }
        if f.agent == Agent::Copilot && scripted(named, &cwd) { run(db, "UPDATE chat SET auto = 1 WHERE id = ?", &[&id])?; }
        // an unfinished last line is left for next time, so the file counts as read only up to there
        mark(at, f.changed)
    })?;
    Ok(!same || at != start)
}
pub fn wipe(db: &Connection, id: i64) -> Done<()> {
    run(db, "DELETE FROM said WHERE rowid IN (SELECT id FROM part WHERE chat = ?)", &[&id])?;
    run(db, "DELETE FROM part WHERE chat = ?", &[&id]).map(|_| ())
}
fn title(db: &Connection, id: i64, text: &str, own: bool) -> Done<()> { run(db, "UPDATE chat SET title = ?1, own_title = ?2 WHERE id = ?3 AND own_title <= ?2", &[&clean_line(text, 200), &own, &id]).map(|_| ()) }

fn take(db: &Connection, id: i64, facts: Vec<Fact>, cwd: &mut String, left_out: &[String]) -> Done<()> {
    let mut off = !cwd.is_empty() && !left_out.is_empty() && left_out.contains(&project_of(Path::new(&*cwd)).1.to_lowercase());
    let (mut began, mut last, mut turns, mut asked, mut first) = (0, 0, 0, String::new(), String::new());
    for f in facts {
        match f {
            Fact::Title { text, own } => title(db, id, &text, own)?,
            Fact::Heard { .. } | Fact::Picture { .. } => {} // it is in the chat that sent it, or only shown
            Fact::Auto => { run(db, "UPDATE chat SET auto = 1 WHERE id = ?", &[&id])?; }
            Fact::Cwd(_) if !cwd.is_empty() => {} // where it began is where it is continued
            Fact::Cwd(c) => {
                let (name, root) = project_of(Path::new(&c));
                run(db, "UPDATE chat SET cwd = ?, project = ?, root = ? WHERE id = ?", &[&c, &name, &root, &id])?;
                off = left_out.contains(&root.to_lowercase());
                *cwd = c;
            }
            Fact::Said { who, text, at } => {
                if !off { say(db, id, who.name(), at, &text)? }
                if at > 0 { if began == 0 { began = at } last = last.max(at) }
                if who == Who::You { turns += 1; if !off { asked = text.chars().take(4000).collect(); if first.is_empty() { first.clone_from(&asked) } } }
            }
        }
    }
    db.prepare_cached("UPDATE chat SET began = CASE WHEN began = 0 OR (:began > 0 AND :began < began) THEN :began ELSE began END, last = max(last, :last), turns = turns + :turns,
        asked = CASE WHEN :asked = '' THEN asked ELSE :asked END, first_asked = CASE WHEN first_asked = '' THEN :first ELSE first_asked END WHERE id = :id")?
        .execute(named_params! { ":began": began, ":last": last, ":turns": turns, ":asked": asked, ":first": first, ":id": id })?;
    Ok(())
}

/// Not every script says it is one. Chats with one request that begin like many others are taken for automated (2, a guess),
/// and so are Copilot chats with one request and no name. Going on with such a chat brings it back.
fn guess_scripts(db: &Connection) -> Done<()> {
    together(db, || Ok(db.execute_batch("UPDATE chat SET auto = 0 WHERE auto = 2 AND turns > 1;
        UPDATE chat SET auto = 2 WHERE auto = 0 AND turns = 1 AND agent IN ('claude', 'codex', 'copilot') AND own_title = 0 AND ((agent = 'copilot' AND title = '') OR (length(first_asked) >= 40 AND substr(first_asked, 1, 40) IN
          (SELECT substr(first_asked, 1, 40) FROM chat WHERE length(first_asked) >= 40 GROUP BY 1 HAVING count(*) >= 5)))")?))
}

/// Reads everything new in the agents' histories. Safe to stop at any moment and to run again.
pub fn import_all(db: &Connection, at: &Homes, o: &Options) -> Done<Tally> {
    let gone: HashSet<String> = db.prepare("SELECT agent || chat_id FROM gone")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let files: Vec<ChatFile> = chat_files(at).into_iter().filter(|f| !gone.contains(&format!("{}{}", f.agent.name(), f.chat_id))).collect();
    let (names, off, mut done) = (codex_names(at), settings::off(db)?, Tally::default());
    for (i, f) in files.iter().enumerate() {
        if (o.stop)() { break }
        let named = if f.agent == Agent::Copilot { copilot_name(&f.file) } else { names.get(&f.chat_id).cloned().unwrap_or_default() };
        match read_file(db, f, &named, &off, o) {
            Ok(new) => done.files += new as usize,
            Err(e) if matches!(kind(&e), Some(ErrorCode::DiskFull | ErrorCode::ReadOnly | ErrorCode::CannotOpen | ErrorCode::DatabaseCorrupt)) => return Err(e),
            Err(_) => done.failed += 1, // one unreadable file must not stop the rest
        }
        (o.progress)(i + 1, files.len());
    }
    if done.files > 0 { guess_scripts(db)? }
    Ok(done)
}
