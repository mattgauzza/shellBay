//! The part that remembers. It reads the agents' chats, searches them, and keeps the timeline, collections and copies.
//! It is a process of its own, so nothing that goes wrong here can end a session.
mod backup;
mod cleanup;
mod copies;
mod db;
mod folder;
mod importer;
mod moments;
mod reading;
mod search;
mod settings;
pub(crate) mod shown;
#[cfg(test)]
mod tests;

use crate::base::{home::{self, homes}, now, text::is_chat_id, types::{Agent, Session, Status}, wire::{self, Heard, Peer}};
use copies::{Copies, size_of};
use db::{Done, Fault, damaged, open_db, set_aside};
use importer::Options;
use moments::Ref;
use rusqlite::Connection;
use search::Filter;
use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::Write, path::{Path, PathBuf}, process::exit, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed}, mpsc::{self, Receiver, RecvTimeoutError, Sender}}, time::{Duration, Instant}};

const EVERY: Duration = Duration::from_secs(600);
const LIVE: Duration = Duration::from_secs(2);
/// Reading for longer than this is a lot of reading.
const LONG: Duration = Duration::from_secs(5);
const SOON: Duration = Duration::from_secs(3);
const LOOK: Duration = Duration::from_millis(1500);
const MOST: i64 = 5000;
/// The keeper starts it again at once after this one.
pub const AGAIN: i32 = 10;

fn log(home: &Path, text: &str) {
    let file = home.join("history.log");
    if fs::metadata(&file).is_ok_and(|m| m.len() > 1_000_000) { let _ = fs::rename(&file, home.join("history.log.old")); }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(file) { let _ = writeln!(f, "{} {text}", now()); }
}
/// Left behind when the database turns out to be damaged, so that the next start puts it aside.
const DAMAGED: &str = "history-damaged.txt";
/// Says why on the way out. The keeper passes it on to the windows.
fn give_up(home: &Path, why: &str) -> ! { log(home, &format!("stopped: {why}")); eprintln!("{why}"); exit(1) }

enum Msg { Window(Heard), Keeper(Heard) }
type Job = Box<dyn FnOnce(&Reader) + Send>;
enum Do { Refresh, Soon, Job(Job) }

/// What both threads use.
struct Shared {
    home: PathBuf, dir: PathBuf,
    windows: Mutex<HashMap<u64, Peer>>,
    open: Mutex<HashMap<String, Session>>,
    /// What cleanup wants an answer about.
    waiting: Mutex<Option<Value>>,
    progress: Mutex<Value>,
    /// How many things wait for the reader. It stops reading for them at the next good moment.
    jobs: AtomicUsize, over: AtomicBool,
}
impl Shared {
    /// Notes a failure. A damaged database ends this process, and the next one starts from the backup.
    fn failed(&self, what: &str, e: &Fault) {
        log(&self.home, &format!("{what}: {e}"));
        if !damaged(e) { return }
        let _ = fs::write(self.home.join(DAMAGED), e.to_string());
        std::thread::sleep(Duration::from_millis(200)); // whoever asked hears of it first
        give_up(&self.home, &e.to_string())
    }
    fn hurry(&self) -> bool { self.jobs.load(Relaxed) > 0 || self.over.load(Relaxed) }
    fn tell(&self, m: &Value) { for p in self.windows.lock().unwrap().values() { p.send(m) } }
    fn changed(&self) { self.tell(&json!({ "t": "changed" })) }
    fn reading(&self, done: usize, total: usize) {
        *self.progress.lock().unwrap() = if total == 0 { Value::Null } else { json!({ "done": done, "total": total }) };
        self.tell(&json!({ "t": "reading", "done": done, "total": total }));
    }
}

/// The thread that reads chats, and does everything else that changes much. Searching goes on beside it.
struct Reader { db: Connection, copies: Copies, at: Arc<Shared>, keeper: Peer }
impl Reader {
    fn run(self, inbox: &Receiver<Do>) {
        let (mut next, mut live) = (Instant::now(), Instant::now() + LIVE);
        while !self.at.over.load(Relaxed) {
            match inbox.recv_timeout(next.min(live).saturating_duration_since(Instant::now())) {
                Ok(Do::Job(job)) => { self.at.jobs.fetch_sub(1, Relaxed); job(&self); continue }
                Ok(Do::Refresh) => next = Instant::now(),
                Ok(Do::Soon) => next = next.min(Instant::now() + SOON),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if Instant::now() >= next {
                next = Instant::now() + EVERY;
                if let Err(e) = self.refresh() { self.at.failed("could not read", &e); give_up(&self.at.home, &e.to_string()) }
                if self.at.hurry() { next = Instant::now() } // it was cut short
            }
            if Instant::now() >= live { self.read_live(); live = Instant::now() + LIVE }
        }
    }
    /// Reads what is new, then brings copies and the backup up to date.
    fn refresh(&self) -> Done<()> {
        // Reading thousands of chats must never be felt in a terminal. What is asked for, and the few new lines of a chat, must not wait on a busy PC
        struct Back;
        impl Drop for Back { fn drop(&mut self) { give_way(false) } }
        let (began, _back) = (Instant::now(), Back);
        let told = Mutex::new(Instant::now());
        let progress = |done, total| { if began.elapsed() > LONG { give_way(true) } let mut t = told.lock().unwrap(); if t.elapsed() > Duration::from_millis(500) { *t = Instant::now(); self.at.reading(done, total) } };
        let read = importer::import_all(&self.db, &homes(), &Options { stop: &|| self.at.hurry(), pause: Duration::from_millis(2), progress: &progress })?;
        if read.failed > 0 { log(&self.at.home, &format!("{} chats could not be read", read.failed)) }
        if read.files > 0 { self.at.changed() }
        self.at.reading(0, 0);
        if self.at.hurry() { return Ok(()) }
        let failed = self.copies.all(&self.db, &|| self.at.hurry())?;
        if failed > 0 { log(&self.at.home, &format!("{failed} chats could not be copied")) }
        match backup::backup(&self.db, &self.at.dir.join("backups"), now()) { Ok(true) => self.at.changed(), Ok(false) => {} Err(e) => self.at.failed("no backup", &e) }
        let last = settings::get(&self.db, settings::CLEANED, 0)?;
        if (now() - last).abs() > cleanup::DAY || self.at.waiting.lock().unwrap().is_some() { self.clean()? }
        Ok(())
    }
    fn clean(&self) -> Done<()> {
        let waiting = cleanup::daily(&self.db, &self.copies, now())?;
        let mut was = self.at.waiting.lock().unwrap();
        if *was != waiting { *was = waiting; drop(was); self.at.changed() }
        Ok(())
    }
    /// Reads the chats being worked on as they grow, and passes new requests on.
    fn read_live(&self) {
        let working: Vec<Session> = self.at.open.lock().unwrap().values().filter(|s| s.status == Status::Working).cloned().collect();
        for s in working {
            let Some(chat) = &s.chat_id else { continue };
            match importer::again(&self.db, s.agent, chat, &Options { stop: &|| self.at.hurry(), pause: Duration::ZERO, progress: &|_, _| {} }) {
                Ok(Some(asked)) => self.keeper.send(&json!({ "t": "asked", "id": s.id, "text": asked })),
                Ok(None) => {}
                Err(e) => self.at.failed("could not read a chat", &e),
            }
        }
    }
}

/// The thread that answers windows and follows the keeper.
struct Desk { db: Connection, copies: Copies, at: Arc<Shared>, reader: Sender<Do>, look_at: Option<Instant>, was: HashMap<String, Status>, /** Everything is in another folder now, and this process is about to end. */ moved: bool }
fn text<'a>(m: &'a Value, name: &str) -> &'a str { m[name].as_str().unwrap_or("") }
fn number(v: &Value) -> Option<i64> { v.as_i64().or_else(|| v.as_f64().map(|n| n as i64)) }
fn refs(v: &Value) -> Vec<Ref> { v.as_array().into_iter().flatten().take(MOST as usize).map(|x| (text(x, "agent").to_owned(), text(x, "chatId").to_owned())).collect() }
fn filter(m: &Value) -> Filter {
    let agent = Some(text(m, "agent")).filter(|a| ["claude", "codex", "copilot", "command", "shell"].contains(a)).map(str::to_owned);
    Filter { auto: m["auto"] == true, agent, root: m["root"].as_str().map(str::to_lowercase), limit: number(&m["limit"]).unwrap_or(100).clamp(1, MOST), before: number(&m["before"]), every: false }
}

impl Desk {
    fn run(mut self, inbox: &Receiver<Msg>) {
        loop {
            let m = match self.look_at {
                None => inbox.recv().ok(),
                Some(t) => match inbox.recv_timeout(t.saturating_duration_since(Instant::now())) { Ok(m) => Some(m), Err(RecvTimeoutError::Timeout) => { self.look(); continue } Err(_) => None },
            };
            match m {
                Some(Msg::Window(Heard::Joined(p))) => { self.at.windows.lock().unwrap().insert(p.id, p); }
                Some(Msg::Window(Heard::Left(id))) => { self.at.windows.lock().unwrap().remove(&id); }
                Some(Msg::Window(Heard::Said(id, m))) => { let p = self.at.windows.lock().unwrap().get(&id).cloned(); if let Some(p) = p { self.answer(&p, m) } }
                Some(Msg::Keeper(Heard::Said(_, m))) => self.keeper_said(&m),
                Some(Msg::Keeper(Heard::Joined(_))) => {}
                Some(Msg::Keeper(Heard::Left(_))) | None => break,
            }
        }
        if self.look_at.is_some() { self.look() }
    }
    fn keeper_said(&mut self, m: &Value) {
        let one = |v: &Value| serde_json::from_value::<Session>(v.clone()).ok();
        match text(m, "t") {
            "sessions" => for s in m["sessions"].as_array().into_iter().flatten().filter_map(one) { self.follow(s) },
            "session" => if let Some(s) = one(&m["session"]) { self.follow(s) },
            "gone" => { self.at.open.lock().unwrap().remove(text(m, "id")); }
            _ => {}
        }
    }
    fn follow(&mut self, s: Session) {
        if let Err(e) = moments::note(&self.db, &s) { self.at.failed("could not note a session", &e) }
        // several often open or close together, and that is one moment
        self.look_at.get_or_insert_with(|| Instant::now() + LOOK);
        // a turn that ended, or a session that closed, has something new to read
        let was = self.was.insert(s.id.clone(), s.status);
        if was.is_some_and(|w| w != s.status) && s.status != Status::Working && s.agent.chats() { let _ = self.reader.send(Do::Soon); }
        self.at.open.lock().unwrap().insert(s.id.clone(), s);
    }
    /// Adds to the timeline if what is open changed.
    fn look(&mut self) {
        self.look_at = None;
        let done = moments::take_moment(&self.db, self.at.open.lock().unwrap().values(), now());
        match done { Ok(true) => self.at.changed(), Ok(false) => {} Err(e) => self.at.failed("no moment", &e) }
    }

    fn answer(&mut self, p: &Peer, m: Value) {
        let re = m["re"].clone();
        let at = self.at.clone();
        let reply = move |p: &Peer, done: Done<Value>| match done { Ok(v) => p.send(&json!({ "re": re, "result": v })), Err(e) => { p.send(&json!({ "re": re, "error": e.to_string() })); if damaged(&e) { at.failed("could not answer", &e) } } };
        if self.moved { return reply(p, Err("The history has just moved. Try again in a moment.".into())) }
        let Some(job) = self.job(&m) else { return reply(p, self.act(&m)) };
        // these wait for the thread that reads, which stops for them
        let (p, at) = (p.clone(), self.at.clone());
        at.jobs.fetch_add(1, Relaxed);
        let _ = self.reader.send(Do::Job(Box::new(move |r| { let done = job(r); r.at.changed(); reply(&p, done) })));
    }
    fn job(&self, m: &Value) -> Option<Box<dyn FnOnce(&Reader) -> Done<Value> + Send>> {
        let m = m.clone();
        Some(match text(&m, "t") {
            "delete" => Box::new(move |r| { for x in refs(&m["items"]) { cleanup::remove(&r.db, &r.copies, &x)? } Ok(Value::Null) }),
            "save-project" => Box::new(move |r| { settings::set_off(&r.db, text(&m, "root"), m["on"] == false)?; Ok(Value::Null) }),
            "keep" => Box::new(move |r| {
                let days = number(&m["days"]).filter(|d| [0, 90, 365, 730].contains(d)).ok_or("That is not one of the choices")?;
                settings::set(&r.db, settings::KEEP, days)?;
                settings::set(&r.db, settings::APPROVED, false)?; // a new limit is asked about before anything is trimmed
                r.clean()?;
                Ok(Value::Null)
            }),
            "clean" => Box::new(|r| { let n = cleanup::clean_now(&r.db, &r.copies, now())?; *r.at.waiting.lock().unwrap() = None; Ok(json!(n)) }),
            _ => return None,
        })
    }
    fn act(&mut self, m: &Value) -> Done<Value> {
        let (db, id, changed) = (&self.db, number(&m["id"]).unwrap_or(-1), |v: Value| { self.at.changed(); Ok(v) });
        match text(m, "t") {
            "days" => Ok(json!(search::days(db, &filter(m))?)),
            "latest" => Ok(json!(search::latest(db, number(&m["projects"]).unwrap_or(40).clamp(1, 200), number(&m["each"]).unwrap_or(4).clamp(1, 20), &filter(m).root)?)),
            "folders" => search::folders(db),
            "search" => Ok(json!(search::search(db, &text(m, "text").chars().take(500).collect::<String>(), &filter(m))?)),
            // which of these chats were started by scripts
            "automated" => {
                let mut ask = db.prepare_cached("SELECT 1 FROM chat WHERE chat_id = ? AND auto > 0")?;
                let mut out = vec![];
                for i in m["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).take(200) { if ask.exists([i])? { out.push(i) } }
                Ok(json!(out))
            }
            "moments" => Ok(json!(moments::moments(db, filter(m).limit, filter(m).before)?)),
            "collections" => Ok(json!(moments::collections(db)?)),
            "save-collection" => {
                let items = if m["now"] == true { self.look(); moments::moments(&self.db, 1, None)?.first().map_or(Value::Null, |m| m["items"].clone()) } else { m["items"].clone() };
                let made = moments::save_collection(&self.db, text(m, "name"), &refs(&items))?;
                self.at.changed();
                Ok(json!(made))
            }
            "rename-collection" => { moments::rename_collection(db, id, text(m, "name"))?; changed(Value::Null) }
            "add-to-collection" => { moments::add_to(db, id, &refs(&m["items"]))?; changed(Value::Null) }
            "drop-from-collection" => { if let Some(r) = refs(&json!([m["item"]])).first() { moments::drop_from(db, id, r)? } changed(Value::Null) }
            "drop-collection" => { moments::drop_collection(db, id)?; changed(Value::Null) }
            "refresh" => { let _ = self.reader.send(Do::Refresh); Ok(Value::Null) }
            "reading" => Ok(self.at.progress.lock().unwrap().clone()),
            "read" => {
                let agent = serde_json::from_value::<Agent>(m["agent"].clone()).ok().filter(|a| a.chats()).ok_or("That is not a chat")?;
                let chat = Some(text(m, "chatId")).filter(|c| is_chat_id(c)).ok_or("That is not a chat")?;
                let upto = number(&m["upto"]).map(|n| n.max(0) as u64);
                // one of the agents this chat started. In Codex those are chats of their own.
                let helper = text(m, "helper");
                if helper.is_empty() { reading::page(db, &self.copies, agent, chat, upto) } else { reading::helper(chat, helper, upto) }
            }
            "printed" => {
                let agent = serde_json::from_value::<Agent>(m["agent"].clone()).ok().filter(|a| a.chats()).ok_or("That is not a chat")?;
                let chat = Some(text(m, "chatId")).filter(|c| is_chat_id(c)).ok_or("That is not a chat")?;
                reading::printed(db, &self.copies, agent, chat, text(m, "helper"), text(m, "id"))
            }
            "put-back" => Ok(json!(self.copies.put_back(db, text(m, "chatId"))?)),
            "storage" => {
                let file = |n: &str| fs::metadata(self.at.dir.join(n)).map_or(0, |m| m.len());
                let (count, began): (i64, i64) = db.query_row("SELECT count(*), coalesce(min(nullif(began, 0)), 0) FROM chat WHERE turns > 0", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
                Ok(json!({ "folder": self.at.dir, "database": file("history.db") + file("history.db-wal"), "copies": size_of(&self.copies.dir), "backup": backup::last(&self.at.dir.join("backups")), "keepDays": settings::keep_days(db)?, "waiting": *self.at.waiting.lock().unwrap(), "off": settings::off(db)?, "projects": search::projects(db)?, "chats": count, "began": began }))
            }
            // a newer shellBay was installed, and the keeper starts it again from there
            "renew" => { self.renew()?; Ok(Value::Null) }
            "move" => { let dir = self.relocate(Path::new(text(m, "folder")))?; self.moved = true; Ok(dir) }
            t => Err(format!("The history does not know \"{}\"", t.chars().take(40).collect::<String>()).into()),
        }
    }
    /// Ends when nothing is being written, so the keeper starts it again from the newest shellBay.
    fn renew(&self) -> Done<()> {
        let ((held, is_held), (let_go, wait)) = (mpsc::channel(), mpsc::channel::<()>());
        self.at.jobs.fetch_add(1, Relaxed);
        self.reader.send(Do::Job(Box::new(move |_| { let _ = held.send(()); let _ = wait.recv(); }))).map_err(|_| "The history is closing")?;
        is_held.recv_timeout(Duration::from_secs(30)).map_err(|_| "The history is busy. Try again in a moment.")?;
        self.db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(300)); exit(AGAIN) });
        std::mem::forget(let_go);
        Ok(())
    }
    /// Moves everything to another folder while nothing is written, then starts again there.
    fn relocate(&self, to: &Path) -> Done<Value> {
        if let Some(why) = folder::refuse(to) { return Err(why.into()) }
        let ((held, is_held), (let_go, wait)) = (mpsc::channel(), mpsc::channel::<()>());
        self.at.jobs.fetch_add(1, Relaxed);
        self.reader.send(Do::Job(Box::new(move |_| { let _ = held.send(()); let _ = wait.recv(); }))).map_err(|_| "The history is closing")?;
        is_held.recv_timeout(Duration::from_secs(30)).map_err(|_| "The history is busy. Try again in a moment.")?;
        self.db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
        let dir = folder::move_to(&self.at.home, &self.at.dir, to)?;
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(500)); exit(AGAIN) });
        std::mem::forget(let_go); // the reader stays held until this process ends
        Ok(json!(dir))
    }
}

/// Whether the thread this is called from gives way to everything else on the PC.
fn give_way(on: bool) { unsafe { use windows_sys::Win32::System::Threading::*; SetThreadPriority(GetCurrentThread(), if on { THREAD_PRIORITY_BELOW_NORMAL } else { THREAD_PRIORITY_NORMAL }); } }

pub fn run() {
    let home = home::home();
    let at = home.clone();
    std::panic::set_hook(Box::new(move |p| give_up(&at, &format!("error {p}"))));
    if let Err(e) = start(&home) { give_up(&home, &e.to_string()) }
    exit(0)
}
fn start(home: &Path) -> Done<()> {
    let dir = folder::find(home)?;
    let file = dir.join("history.db");
    if home.join(DAMAGED).exists() { set_aside(&file)?; fs::remove_file(home.join(DAMAGED))?; log(home, "a damaged history was put aside") }
    let (first, new) = open_db(&file)?;
    if new && backup::restore(&first, &dir.join("backups")) { log(home, "the history was filled from a backup") }
    let second = open_db(&file)?.0;
    folder::remove_old(home, &dir);

    let pipes = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build()?;
    let (tell, inbox) = mpsc::channel();
    let hear = |make: fn(Heard) -> Msg| { let tell = tell.clone(); move |h| { let _ = tell.send(make(h)); } };
    let keeper = pipes.block_on(async {
        // one that belonged to the keeper before may still be finishing
        let mut tries = 0;
        while let Err(e) = wire::serve(home, "history", hear(Msg::Window)) { tries += 1; if tries > 25 { return Err(e.into()) } tokio::time::sleep(Duration::from_millis(200)).await }
        wire::connect(home, "", hear(Msg::Keeper)).await.map_err(|_| db::Fault::from("The keeper is not there"))
    })?;
    drop(tell);
    fs::write(home.join("history.json"), json!({ "pid": std::process::id(), "version": env!("CARGO_PKG_VERSION") }).to_string())?;
    keeper.send(&json!({ "t": "helper" }));

    let at = Arc::new(Shared { home: home.into(), dir: dir.clone(), windows: Mutex::default(), open: Mutex::default(), waiting: Mutex::default(), progress: Mutex::default(), jobs: AtomicUsize::new(0), over: AtomicBool::new(false) });
    let copies = || Copies { dir: dir.join("copies"), claudes: homes().claudes().cloned().collect() };
    let (reader, to_do) = mpsc::channel();
    let (done, is_done) = mpsc::channel();
    let r = Reader { db: first, copies: copies(), at: at.clone(), keeper };
    std::thread::spawn(move || { r.run(&to_do); let _ = done.send(()); });
    Desk { db: second, copies: copies(), at: at.clone(), reader, look_at: None, was: HashMap::new(), moved: false }.run(&inbox);
    // the keeper is gone. The piece being read is finished first.
    at.over.store(true, Relaxed);
    let _ = is_done.recv_timeout(Duration::from_secs(3));
    Ok(())
}
