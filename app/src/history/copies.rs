//! Exact, compressed copies of chats, up to the last complete line. What is new is added as another compressed block,
//! so a long chat is not packed again after every turn. The database knows how much of a copy is good.
use super::{db::{Done, run}, settings};
use crate::base::text::is_chat_id;
use rusqlite::{Connection, OptionalExtension, Row};
use std::{fs, io::{self, Read, Seek, SeekFrom}, path::{Component, Path, PathBuf}};

struct Chat { id: i64, agent: String, chat_id: String, file: PathBuf, read: i64, copied: i64, size: i64, root: String }
const COLUMNS: &str = "id, agent, chat_id, file, read, copied, copy_size, lower(root)";
fn chat(r: &Row) -> rusqlite::Result<Chat> { Ok(Chat { id: r.get(0)?, agent: r.get(1)?, chat_id: r.get(2)?, file: r.get::<_, String>(3)?.into(), read: r.get(4)?, copied: r.get(5)?, size: r.get(6)?, root: r.get(7)? }) }

pub struct Copies {
    pub dir: PathBuf,
    /// Claude's own folders, the only places a chat is put back.
    pub claudes: Vec<PathBuf>,
}
impl Copies {
    pub fn path(&self, agent: &str, id: &str) -> Done<PathBuf> {
        if !is_chat_id(id) || !["claude", "codex", "copilot"].contains(&agent) { return Err("That is not a chat".into()) }
        Ok(self.dir.join(agent).join(format!("{id}.jsonl.zst")))
    }
    /// Where the copy of an earlier version goes when a chat's file was replaced.
    fn before(copy: &Path) -> PathBuf { copy.with_extension("").with_extension("before.jsonl.zst") }

    /// Brings every copy up to date: Claude's chats, because Claude deletes them, and everything run in shellBay. Gives how many failed.
    pub fn all(&self, db: &Connection, stop: &dyn Fn() -> bool) -> Done<usize> {
        let off = settings::off(db)?;
        let due: Vec<Chat> = db.prepare(&format!("SELECT {COLUMNS} FROM chat WHERE (agent = 'claude' OR ours = 1) AND file <> '' AND read > copied AND trimmed = 0 ORDER BY last DESC"))?.query_map([], chat)?.collect::<Result<_, _>>()?;
        let mut failed = 0;
        for c in due {
            if stop() { break }
            if !off.contains(&c.root) && self.add(db, &c).is_err() { failed += 1 }
        }
        Ok(failed)
    }
    fn add(&self, db: &Connection, c: &Chat) -> Done<()> {
        let mut source = fs::File::open(&c.file)?; // before anything is changed
        let to = self.path(&c.agent, &c.chat_id)?;
        if let Some(d) = to.parent() { fs::create_dir_all(d)? }
        let (mut from, mut size) = (c.copied as u64, c.size as u64);
        match fs::metadata(&to) {
            Ok(m) if m.len() < size => (from, size) = (0, 0),
            // the chat was replaced by another version: what it was before is worth keeping
            Ok(_) if from == 0 && size > 0 => { fs::rename(&to, Self::before(&to))?; size = 0 }
            Ok(_) => {}
            Err(_) => (from, size) = (0, 0),
        }
        let mut out = fs::OpenOptions::new().create(true).write(true).truncate(false).open(&to)?;
        out.set_len(size)?; // anything after it was left by a copy that was cut short
        out.seek(SeekFrom::End(0))?;
        source.seek(SeekFrom::Start(from))?;
        let mut pack = zstd::Encoder::new(&mut out, 3)?;
        pack.include_checksum(true)?;
        let want = c.read as u64 - from;
        if io::copy(&mut source.take(want), &mut pack)? != want { return Err("The chat became shorter".into()) }
        pack.finish()?;
        out.sync_all()?;
        run(db, "UPDATE chat SET copied = ?1, copy_size = ?2 WHERE id = ?3 AND read >= ?1", &[&c.read, &(out.metadata()?.len() as i64), &c.id]).map(|_| ())
    }

    /// Puts back a chat that Claude deleted. "here" means its file exists, "gone" that there is no good copy.
    /// This is the only place that writes to an agent's folder, and it never overwrites.
    pub fn put_back(&self, db: &Connection, id: &str) -> Done<&'static str> {
        let Some(c) = db.query_row(&format!("SELECT {COLUMNS} FROM chat WHERE agent = 'claude' AND chat_id = ? AND file <> ''"), [id], chat).optional()? else { return Ok("unknown") };
        if c.file.exists() { return Ok("here") }
        let inside = self.claudes.iter().any(|d| c.file.starts_with(d.join("projects"))) && !c.file.components().any(|p| p == Component::ParentDir);
        if c.copied == 0 || !inside { return Ok("gone") }
        let part = c.file.with_extension(format!("jsonl.shellbay-{}", std::process::id()));
        let made = (|| -> Done<()> {
            if let Some(d) = c.file.parent() { fs::create_dir_all(d)? }
            let mut out = fs::File::create(&part)?;
            let whole = io::copy(&mut zstd::Decoder::new(fs::File::open(self.path("claude", id)?)?.take(c.size as u64))?, &mut out)?;
            out.sync_all()?;
            if whole != c.copied as u64 { return Err("The copy is not whole".into()) }
            Ok(fs::hard_link(&part, &c.file)?) // fails if the file is there after all
        })();
        let _ = fs::remove_file(&part);
        Ok(match made { Ok(()) => "back", Err(_) if c.file.exists() => "here", Err(_) => "gone" })
    }

    pub fn drop(&self, agent: &str, id: &str) -> Done<()> {
        let f = self.path(agent, id)?;
        for x in [Self::before(&f), f] { if let Err(e) = fs::remove_file(&x) && e.kind() != io::ErrorKind::NotFound { return Err(e.into()) } }
        Ok(())
    }
}

pub fn size_of(dir: &Path) -> u64 { fs::read_dir(dir).into_iter().flatten().flatten().map(|e| match e.metadata() { Ok(m) if m.is_dir() => size_of(&e.path()), Ok(m) => m.len(), Err(_) => 0 }).sum() }
