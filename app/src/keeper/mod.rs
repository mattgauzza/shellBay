//! The part that owns the terminals. One thread holds everything and takes one thing at a time, so nothing here needs a lock.
mod artifacts;
mod beta;
mod browser;
mod actions;
pub mod elsewhere;
pub mod engine;
mod engines;
mod helper;
pub mod launch;
pub mod line;
mod pty;
mod reports;
mod resume;
mod saved;
mod shadow;
mod input;
mod plans;
mod vocabulary;
mod empirical;
mod screen;
mod sleep;
mod tell;
mod terminals;
pub mod tools;
pub mod shell;
pub mod status;
mod tunnels;

use crate::{base::{asked::{codex_asked, request}, home, now, text::clean_line, types::*, win, wire::{self, Heard, Peer}}, re};
pub use launch::agent_of;
pub use browser::{CLOSED as BROWSER_CLOSED, on as browser_on};
use pty::Pty;
use reports::{Codex, Reports, last_words};
use screen::{FEW, MANY, Said, Screen};
use serde_json::{Value, json};
use status::{Signal, State};
use tunnels::Tunnels;
use std::{collections::{HashMap, HashSet}, fs, io::Write, path::{Path, PathBuf}, sync::mpsc::{self, RecvTimeoutError, Sender}, time::{Duration, Instant}};

const TICK: Duration = Duration::from_millis(500);
const ALONE: Duration = Duration::from_secs(30);
/// How often what a command prints is kept while it runs.
const KEEP: i64 = 30_000;
const BACKLOG_HOLD: usize = 4_000_000;

pub struct Refused(pub String, pub &'static str);
pub type Answer = Result<Value, Refused>;
pub fn refuse<T>(text: &str) -> Result<T, Refused> { Err(Refused(text.into(), "refused")) }

enum Msg {
    Pipe(Heard),
    Signal(String, Signal),
    /// "run" tells one start of a session from the next.
    Started { id: String, run: u64, made: Result<(Pty, Option<String>), String> },
    Output { id: String, run: u64, text: String },
    Over { id: String, run: u64, code: i64 },
    /// An engine was started, with its chat and what it is asked first.
    EngineStarted { id: String, run: u64, made: Result<(engine::Proc, engines::Talk, Option<String>, Option<String>), String> },
    EngineLine { id: String, run: u64, line: String },
    EngineOver { id: String, run: u64, code: i64, last: String },
    Asked(String, String),
    /// When the usage limit that stopped a session ends.
    Limit(String, i64),
    /// The folder a request needs has been looked at.
    Looked { peer: u64, m: Value, found: actions::Looked },
    Tunnel { id: String, run: u64, said: tunnels::Said },
    Saved(bool),
    /// The history cannot run, and why.
    NoHistory(String),
    /// Something to say in a session, such as a program that did not start again when it woke.
    Note(String, String),
}

/// An agent that ends sooner could not start, and one that ends right after a key was told to. In milliseconds.
const SETTLED: i64 = 15_000;
const TYPED: i64 = 5000;
struct Live {
    run: u64, pty: Pty, screen: Screen, state: State, codex: Option<Codex>,
    /// Output that has not been sent to the windows yet.
    group: String,
    last_output: i64, tail: String, closing: Option<Instant>,
    prompt_seen: bool, answered: bool,
    /// When the user last pressed Esc or Ctrl+C, until it is known what that did.
    stop_at: i64,
    /// When the user last typed anything.
    typed: i64,
    /// It is asking whether to trust the folder, which agents do before they report anything.
    trust: bool,
    heard: bool, sent_at: i64,
    /// When it began, and when what it printed was last kept.
    began: i64, kept: i64,
    /// For its usage limit to end, and how often it went on by itself since the person typed.
    wait: Option<resume::Wait>, resumed: u8,
}
/// A session whose program is being started, with what was asked of it and what it printed meanwhile.
struct Starting { run: u64, size: Size, waiting: Vec<(u64, Value)>, early: Vec<Msg> }

struct Keeper {
    shadow: shadow::Shadow,
    vocabulary: vocabulary::Vocabulary,
    /// The plan limits of each agent account, which every chat shares.
    plans: plans::Plans,
    home: PathBuf, me: Sender<Msg>, saver: Sender<Vec<Session>>, reports: Reports, tunnels: Tunnels,
    peers: HashMap<u64, (Peer, HashSet<String>)>,
    /// shellBay's own helpers. They hear what windows hear, but do not keep the keeper alive.
    helpers: HashMap<u64, Peer>, no_history: Option<String>,
    sessions: Vec<Session>, live: HashMap<String, Live>, starting: HashMap<String, Starting>,
    /// Sessions whose agent runs as an engine, without a terminal.
    engines: HashMap<String, engines::EngineLive>,
    /// Sessions whose folder is being looked at, with what was asked meanwhile, and what was found for the request being answered.
    looking: HashMap<String, Vec<(u64, Value)>>, looked: Option<actions::Looked>,
    /// What a new session's agent is asked first, until it starts.
    first: HashMap<String, String>,
    /// Whether what sessions started does anything, and when sleeping sessions were last looked at.
    activity: crate::base::activity::Activity,
    sleep_look: Instant,
    /// When connections were last looked at, which is more often than the rest, as a short request between looks is use too.
    conn_look: Instant,
    /// How long sessions sit before they sleep, and when that was read. None until it is read again.
    sleep_setting: Option<(Option<i64>, Instant)>,
    /// The sessions each window shows now, which do not go to sleep.
    showing: HashMap<u64, HashSet<String>>,
    /// The programs started again for a session when it woke, with when they began.
    restored: HashMap<String, Vec<(u32, u64)>>,
    /// Messages from other chats for one whose engine is still starting, handed to it once it has.
    told_early: HashMap<String, Vec<String>>,
    /// How many messages the agents in each group sent each other since Matt last wrote to one of them.
    group_runs: HashMap<String, u32>,
    /// The number of messages a group may send without Matt, as Settings has it.
    group_limit: Option<u32>,
    /// What each chat's agent said it did this turn, with shellBay's wrap_up tool, which is its line in the list when the turn ends.
    recaps: HashMap<String, String>,
    /// The browser in the side panel: its helpers, its window, the chats' keys and what waits for Matt.
    browser: browser::State,
    /// When each session last did anything or was asked anything: it sleeps only after it has been still this long.
    idle_since: HashMap<String, i64>,
    /// The last screen of sessions that ended but are still in the list, so an error stays readable.
    last: HashMap<String, (String, Size)>,
    held: Vec<(u64, String)>, runs: u64, save_failed: bool, quitting: bool,
    /// Sessions started again after a keeper stopped them, such as for an update. Until the person types in one, or it needs them, nothing it does moves it up the list.
    waking: HashSet<String>,
}

/// False for an address with a port that cannot exist.
fn possible(url: &str) -> bool { re!(r"^https?://(?:\[::1\]|[^/:]+):(\d+)").captures(url).ok().flatten().is_none_or(|c| c[1].parse::<u16>().is_ok()) }

fn log(home: &Path, text: &str) {
    let file = home.join("keeper.log");
    if fs::metadata(&file).is_ok_and(|m| m.len() > 1_000_000) { let _ = fs::rename(&file, home.join("keeper.log.old")); }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(file) { let _ = writeln!(f, "{} {text}", now()); }
}

pub fn run() {
    // a process that starts in a group of its own ignores Ctrl+C, and so does all it starts: in a terminal nothing could be stopped with it
    unsafe { windows_sys::Win32::System::Console::SetConsoleCtrlHandler(None, 0) };
    let home = home::home();
    let _ = fs::create_dir_all(&home);
    let dir = home.clone();
    std::panic::set_hook(Box::new(move |p| log(&dir, &format!("error {p}"))));
    let pipes = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("no threads");
    let (me, inbox) = mpsc::channel();
    let hear = { let me = me.clone(); move |h| { let _ = me.send(Msg::Pipe(h)); } };
    // the pipe's name is also the lock: when another keeper has it, that one is used
    if let Err(e) = pipes.block_on(async { wire::serve(&home, "", hear) }) {
        if e.raw_os_error() != Some(5) { log(&home, &format!("could not start: {e}")) }
        return;
    }
    let _ = fs::write(home.join("keeper.json"), json!({ "pid": std::process::id(), "began": win::started(std::process::id()).unwrap_or(0).to_string(), "version": wire::PROTOCOL }).to_string());
    let tell = { let me = me.clone(); move |id, s| { let _ = me.send(Msg::Signal(id, s)); } };
    let reports = match Reports::start(&home, tell) { Ok(r) => r, Err(e) => return log(&home, &format!("could not start: {e}")) };
    let (saver, to_save) = mpsc::channel::<Vec<Session>>();
    let saving = {
        let (home, me) = (home.clone(), me.clone());
        std::thread::spawn(move || while let Ok(mut all) = to_save.recv() {
            while let Ok(newer) = to_save.try_recv() { all = newer }
            let done = saved::write(&home, &all);
            if let Err(e) = &done { log(&home, &format!("could not save: {e}")) }
            let _ = me.send(Msg::Saved(done.is_ok()));
        })
    };
    let (mut sessions, whole) = saved::read(&home);
    // nothing of the browser lasts past the keeper: its asks and helpers were in the one that ended
    for s in &mut sessions { (s.browsing, s.browser_ask, s.browser_want) = (false, None, false) }
    std::thread::spawn(shell::powershell); // the first session then does not wait for the copy
    if whole { saved::tidy(&home, &sessions) }
    if std::env::var("SHELLBAY_HISTORY").as_deref() != Ok("0") { helper::start(home.clone(), me.clone()) }
    let mut k = Keeper { plans: plans::Plans::read(&home, &sessions), vocabulary: vocabulary::Vocabulary::new(&home), shadow: shadow::Shadow::start(&home), tunnels: Tunnels::read(&home, me.clone()), home: home.clone(), me, saver, reports, peers: HashMap::new(), activity: Default::default(), sleep_look: Instant::now(), conn_look: Instant::now(), sleep_setting: None, showing: HashMap::new(), restored: HashMap::new(), told_early: HashMap::new(), group_runs: HashMap::new(), group_limit: None, recaps: HashMap::new(), browser: Default::default(), idle_since: HashMap::new(), helpers: HashMap::new(), no_history: None, sessions, live: HashMap::new(), engines: HashMap::new(), starting: HashMap::new(), looking: HashMap::new(), looked: None, first: HashMap::new(), last: HashMap::new(), held: vec![], runs: 0, save_failed: false, quitting: false, waking: HashSet::new() };
    let (mut ticked, mut alone) = (Instant::now(), Instant::now());
    while !(k.quitting && k.live.is_empty() && k.engines.is_empty() && k.starting.is_empty()) {
        // while a window is behind, it is looked at more often
        let wait = if k.held.is_empty() { (ticked + TICK).saturating_duration_since(Instant::now()) } else { Duration::from_millis(10) };
        match inbox.recv_timeout(wait) {
            Ok(m) => {
                k.safely(|k| k.take(m));
                // everything that has arrived is taken before anything is sent, which groups heavy output without delaying typing
                for _ in 0..64 { match inbox.try_recv() { Ok(m) => k.safely(|k| k.take(m)), Err(_) => break } }
                k.flush();
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if std::mem::take(&mut k.tunnels.changed) { k.tell(&json!({ "t": "tunnels", "tunnels": k.tunnels.list() })) }
        k.let_go();
        if ticked.elapsed() >= TICK { ticked = Instant::now(); k.safely(Keeper::watch) }
        if !k.peers.is_empty() || !k.live.is_empty() || !k.engines.is_empty() || !k.starting.is_empty() || k.tunnels.active() { alone = Instant::now() } else if alone.elapsed() > ALONE { break }
    }
    k.save();
    drop(k);
    let _ = saving.join();
    let _ = fs::remove_file(home.join("keeper.json"));
    pipes.shutdown_timeout(Duration::from_millis(200));
}

/// Writes down everything a session's screen still has, so that it outlives the program and the keeper.
fn keeping(home: &Path, id: &str, screen: &mut Screen) -> impl FnOnce() + Send + 'static + use<> {
    let s = saved::Screen { cols: screen.size.cols, rows: screen.size.rows, data: screen.snapshot(), text: screen.text() };
    let (home, id) = (home.to_owned(), id.to_owned());
    move || if let Err(e) = saved::keep_screen(&home, &id, &s) { log(&home, &format!("could not keep what was printed: {e}")) }
}

impl Keeper {
    /// One fault must not end every session. It is logged by the hook set at the start.
    fn safely(&mut self, f: impl FnOnce(&mut Self)) { let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(self))); }
    fn session(&self, id: &str) -> Option<&Session> { self.sessions.iter().find(|s| s.id == id) }
    fn tell(&self, m: &Value) { let text = m.to_string(); for p in self.peers.values().map(|p| &p.0).chain(self.helpers.values()) { p.send_text(text.clone()) } }
    fn save(&self) { let _ = self.saver.send(self.sessions.clone()); }

    /// Changes a session and tells the windows, if anything is different. With "keep", it is also saved.
    fn change(&mut self, id: &str, keep: bool, f: impl FnOnce(&mut Session)) {
        let quiet = self.live.get(id).map(|l| l.state.output_at);
        let Some(s) = self.sessions.iter_mut().find(|s| s.id == id) else { return };
        let before = s.clone();
        f(s);
        if s.limits != before.limits && let Some(v) = &s.limits { self.shadow.limits(s, v) }
        if s.status != before.status { s.quiet_since = if s.status == Status::Quiet { quiet } else { None } }
        if s.status != before.status || s.asked != before.asked { self.idle_since.insert(id.into(), now()); }
        // looking at what is done is no news, and a server that prints now and then is not either
        let news = s.status != before.status && !matches!((before.status, s.status), (Status::Done, Status::Idle) | (Status::Running, Status::Quiet) | (Status::Quiet, Status::Running));
        // shellBay or Windows ending a session is no news, nor is it coming back afterwards, until the person sends something in it or it needs them
        // and going to sleep is not either
        let news = news && (!self.waking.contains(id) || s.status == Status::NeedsYou) && !(s.status == Status::Ended && s.interrupted && !before.interrupted) && s.status != Status::Asleep;
        if news || s.asked != before.asked { s.moved_at = now() }
        if *s == before { return }
        let m = json!({ "t": "session", "session": s });
        self.tell(&m);
        if keep { self.save() }
    }

    fn plans_event(&self) -> Value { json!({ "t": "plans", "plans": self.plans.list() }) }
    /// A chat heard its plan's limits. They are its account's, so every chat has them at once.
    fn hear_limits(&mut self, id: &str, v: Value, at: i64) {
        let Some(s) = self.sessions.iter().find(|s| s.id == id) else { return };
        if self.plans.heard(s, &v, at) { let m = self.plans_event(); self.tell(&m) }
        if self.session(id).is_some_and(|s| s.limits.as_ref() != Some(&v)) { self.change(id, false, |s| s.limits = Some(v)) }
    }

    fn take(&mut self, m: Msg) {
        // a program can print, or even end, before it is said to have started
        if let Msg::Output { id, run, .. } | Msg::Over { id, run, .. } | Msg::EngineLine { id, run, .. } | Msg::EngineOver { id, run, .. } = &m && let Some(s) = self.starting.get_mut(id).filter(|s| s.run == *run) { return s.early.push(m) }
        match m {
            Msg::Pipe(Heard::Joined(p)) => {
                p.send(&json!({ "t": "keeper", "runs": std::env::current_exe().unwrap_or_default() }));
                p.send(&json!({ "t": "sessions", "sessions": self.sessions }));
                p.send(&json!({ "t": "tunnels", "tunnels": self.tunnels.list() }));
                p.send(&self.plans_event());
                if self.save_failed { p.send(&json!({ "t": "saving", "ok": false })) }
                if let Some(why) = &self.no_history { p.send(&json!({ "t": "history", "ok": false, "text": why })) }
                self.peers.insert(p.id, (p, HashSet::new()));
            }
            Msg::Pipe(Heard::Left(id)) => { self.peers.remove(&id); self.browser.host_left(id); self.helpers.remove(&id); self.showing.remove(&id); }
            Msg::Pipe(Heard::Said(id, m)) => self.answer(id, m),
            Msg::Signal(id, s) => self.signal(&id, s, now()),
            Msg::Started { id, run, made } => self.started(&id, run, made),
            Msg::Output { id, run, text } => self.output(&id, run, text),
            Msg::Over { id, run, code } => self.over(&id, run, code),
            Msg::Note(id, text) => self.change(&id, true, |s| s.note = text),
            Msg::EngineStarted { id, run, made } => self.engine_started(&id, run, made),
            Msg::EngineLine { id, run, line } => self.engine_line(&id, run, &line),
            Msg::EngineOver { id, run, code, last } => self.engine_over(&id, run, code, last),
            Msg::Looked { peer, m, found } => {
                self.looked = Some(found);
                self.reply(peer, &m);
                self.looked = None;
                for (peer, m) in m["id"].as_str().and_then(|id| self.looking.remove(id)).unwrap_or_default() { self.answer(peer, m) }
            }
            Msg::Limit(id, at) => self.wait(&id, Some(at)),
            Msg::Asked(id, text) => self.change(&id, true, |s| s.asked = text),
            Msg::Tunnel { id, run, said } => self.tunnels.heard(&id, run, said),
            Msg::NoHistory(why) => { self.tell(&json!({ "t": "history", "ok": false, "text": why })); self.no_history = Some(why) }
            Msg::Saved(ok) => if ok == self.save_failed { self.save_failed = !ok; self.tell(&json!({ "t": "saving", "ok": ok })) },
        }
    }

    fn answer(&mut self, peer: u64, m: Value) {
        if let Some(w) = m["id"].as_str().and_then(|id| self.looking.get_mut(id)) { return w.push((peer, m)) }
        // something that needs the terminal waits until there is one
        if let (Some("attach" | "forget" | "write" | "say" | "answer" | "set" | "stop"), Some(s)) = (m["t"].as_str(), m["id"].as_str().and_then(|id| self.starting.get_mut(id))) { return s.waiting.push((peer, m)) }
        if !self.look_first(peer, &m) { self.reply(peer, &m) }
    }
    fn reply(&mut self, peer: u64, m: &Value) {
        let re = m["re"].clone();
        let reply = match self.act(peer, m) { Ok(result) => json!({ "re": re, "result": result }), Err(Refused(text, code)) => json!({ "re": re, "error": text, "code": code }) };
        if !re.is_null() && let Some((p, _)) = self.peers.get(&peer) { p.send(&reply) }
    }

    fn signal(&mut self, id: &str, mut x: Signal, at: i64) {
        // the limits say nothing about what it does now
        if let Signal::Limits(v) = &x { return self.hear_limits(id, v.clone(), at) }
        let Some(l) = self.live.get_mut(id) else { return };
        if !matches!(x, Signal::Tick | Signal::Output | Signal::Seen | Signal::PromptGone) { l.heard = true }
        let heard = x.clone();
        if let Signal::TurnEnd { text: text @ None, .. } = &mut x { *text = Some(last_words(&l.screen.visible())) }
        if matches!(x, Signal::Prompt { .. }) { l.prompt_seen = false; l.answered = false }
        let began = if let Signal::TurnStart { text } = &x { Some(text.clone()) } else { None };
        l.state.next(x, at);
        let (status, note, failed, chat) = (l.state.status, clean_line(&l.state.note, 200), l.state.failed, l.state.chat.clone());
        let asking = l.state.prompt.as_ref().and_then(|p| p.change.clone());
        let Some(was) = self.session(id).cloned() else { return };
        let mut s = Session { note, failed, asking, chat_id: chat.clone(), ..was.clone() };
        if s.closed_at.is_none() { s.status = status }
        if let Some(text) = began {
            s.started = true;
            let (asked, title) = (request(&text), clean_line(&text, 80));
            if !asked.is_empty() { s.asked = asked } else if s.agent == Agent::Codex { self.read_asked(id, chat) } // its log is written just after its title changes
            if s.title_by == TitleBy::Default && !title.is_empty() { s.title = title }
        }
        // which ones were working has to be known after a power cut too
        let keep = (was.status == Status::Working) != (s.status == Status::Working) || (&was.chat_id, was.started, &was.title, &was.asked) != (&s.chat_id, s.started, &s.title, &s.asked);
        self.change(id, keep, |x| *x = s);
        self.limited(id, &heard);
    }
    fn read_asked(&self, id: &str, chat: Option<String>) {
        let (me, id) = (self.me.clone(), id.to_owned());
        let Some(chat) = chat else { return };
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(1));
            if let Some(t) = codex_asked(&chat, &home::homes().codex) { let _ = me.send(Msg::Asked(id, t)); }
        });
    }

    /// Starts a session's agent, and first what it kept when it went to sleep. What could not start again is said.
    fn start(&mut self, id: &str, size: Size, resume: bool) {
        let said = self.bring_back(id);
        self.start_now(id, size, resume);
        if !said.is_empty() { self.change(id, true, |s| s.note = said.join(" ")) }
    }
    fn start_now(&mut self, id: &str, size: Size, resume: bool) {
        self.last.remove(id);
        self.idle_since.insert(id.into(), now());
        // coming back after a restart or from sleep is no news
        if self.session(id).is_some_and(|s| s.interrupted || s.status == Status::Asleep) { self.waking.insert(id.into()); } else { self.waking.remove(id); }
        self.change(id, true, |s| *s = Session { status: status::first(s.agent), note: String::new(), started: resume, open: true, closed_at: None, ended_at: None, exit_code: None, interrupted: false, midway: false, url: None, weak: false, resumes_at: None, engine_ok: launch::uses_engine(s), ..s.clone() });
        let Some(s) = self.session(id).cloned() else { return };
        if s.engine && s.remote.is_none() { return self.start_engine(s, resume) }
        let mut hooks = self.reports.files_for(s.agent, id, resume::choices(&self.home).get("claude").and_then(Value::as_bool));
        if let (Ok(h), Some(r)) = (&mut hooks, self.first.remove(id)) { h.request = Some(r) }
        self.runs += 1;
        let (run, me) = (self.runs, self.me.clone());
        self.starting.insert(id.into(), Starting { run, size, waiting: vec![], early: vec![] });
        let forward = s.remote.as_ref().and_then(|r| self.tunnels.get(r.tunnel.as_deref()?).ok()).map(tunnels::forward);
        let key = self.browser.key_for(&s.id);
        // Windows may check the program first, which can take seconds
        std::thread::spawn(move || {
            let made = (|| {
                let p = match &s.remote {
                    Some(r) => launch::remote(r, &s.command, resume, forward.as_ref().map_or(&[], |f| f))?,
                    None => launch::plan(s.agent, &s.command, s.chat_id.as_deref().filter(|_| resume), resume, hooks.map_err(|e| e.to_string())?)?,
                };
                let cwd = if s.remote.is_some() { home::user_folder().display().to_string() } else { s.cwd.clone() };
                let env = launch::env_for(&s, p.env.into_iter().chain([("SHELLBAY_BROWSER_KEY", key.clone())]).collect())?;
                let (a, b, x, y) = (me.clone(), me.clone(), s.id.clone(), s.id.clone());
                let pty = Pty::start(&p.file, &p.args, &cwd, &env, size, move |text| { let _ = a.send(Msg::Output { id: x.clone(), run, text }); }, move |code| { let _ = b.send(Msg::Over { id: y, run, code }); }).map_err(|e| e.to_string())?;
                Ok((pty, p.chat))
            })();
            let _ = me.send(Msg::Started { id: s.id, run, made });
        });
    }
    fn started(&mut self, id: &str, run: u64, made: Result<(Pty, Option<String>), String>) {
        if self.starting.get(id).is_none_or(|s| s.run != run) { return }
        let Some(begun) = self.starting.remove(id) else { return };
        match made {
            Err(e) => {
                log(&self.home, &format!("could not start: {e}"));
                self.change(id, true, |s| { s.status = Status::Ended; s.ended_at = Some(now()); s.note = format!("It could not be started: {}", clean_line(&e, 150)) });
            }
            Ok((pty, chat)) => {
                let Some(s) = self.session(id) else { return pty.kill() };
                let (agent, open, far) = (s.agent, s.open, s.remote.is_some());
                let mut state = State::new(agent, now());
                if !far { state.chat = chat.clone() }
                if self.quitting { pty.kill() }
                self.live.insert(id.into(), Live { run, pty, screen: Screen::new(begun.size, if agent.chats() { FEW } else { MANY }), state, codex: (agent == Agent::Codex).then(Codex::default), group: String::new(), last_output: now(), typed: 0, tail: String::new(), closing: (!open).then(|| Instant::now() + actions::UNDO), prompt_seen: false, answered: false, stop_at: 0, trust: false, heard: false, sent_at: 0, began: now(), kept: now(), wait: None, resumed: 0 });
                self.change(id, true, |s| if let Some(r) = &mut s.remote { r.chat = chat } else { s.chat_id = chat });
            }
        }
        for m in begun.early { self.take(m) }
        for (peer, m) in begun.waiting { self.answer(peer, m) }
    }

    fn output(&mut self, id: &str, run: u64, text: String) {
        let Some(l) = self.live.get_mut(id).filter(|l| l.run == run) else { return };
        l.last_output = now();
        let said = l.screen.feed(&text);
        l.pty.gate.taken(text.len());
        l.group += &text;
        if self.sessions.iter().any(|s| s.id == id && s.url.is_none() && s.remote.is_none() && !s.agent.chats()) {
            l.tail += &text;
            let mut cut = l.tail.len().saturating_sub(4000);
            while !l.tail.is_char_boundary(cut) { cut += 1 }
            l.tail.drain(..cut);
            let plain = re!(r"\x1b\[[0-9;?]*[A-Za-z]").replace_all(&l.tail, "");
            let url = re!(r#"https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:/[^\s"'<>]*)?(?=[\s"'<>])"#).find(&*plain).ok().flatten().map(|m| m.as_str().to_owned()).filter(|u| possible(u));
            if url.is_some() { self.change(id, true, |s| s.url = url) }
        }
        for x in said {
            match x {
                Said::Answer(t) => if let Some(l) = self.live.get(id) { l.pty.write(&t) },
                Said::Title(t) => self.titled(id, &t),
                Said::Notice(t) => if let Some(s) = self.live.get_mut(id).and_then(|l| l.codex.as_mut()).map(|c| c.notice(&t, now())) { self.signal(id, s, now()) },
            }
        }
    }

    fn titled(&mut self, id: &str, raw: &str) {
        let mut title = raw.to_owned();
        if let Some(c) = self.live.get_mut(id).and_then(|l| l.codex.as_mut()) {
            let signals = c.title(raw, now());
            title = c.name.clone();
            for x in signals { self.signal(id, x, now()) }
        }
        let title = clean_line(&title, 80).trim_start_matches(|c: char| !c.is_alphanumeric() && !"\"'([/~.".contains(c)).to_owned();
        if title.is_empty() || re!(r"(?i)pwsh|powershell|^(claude( code)?|codex|github copilot|copilot|node|npm)$|^[a-z]:\\").is_match(&title).unwrap_or(true) { return }
        self.change(id, true, |s| if s.title_by != TitleBy::User { s.title = title; s.title_by = TitleBy::Agent });
    }

    fn over(&mut self, id: &str, run: u64, code: i64) {
        self.flush();
        if self.live.get(id).is_none_or(|l| l.run != run) { return }
        let Some(mut l) = self.live.remove(id) else { return };
        self.reports.forget(id);
        self.browser_turn_end(id);
        // what a command printed is kept, because nothing else has it
        if self.session(id).is_some_and(|s| !s.agent.chats()) {
            let write = keeping(&self.home, id, &mut l.screen);
            if self.quitting { write() } else { std::thread::spawn(write); }
        }
        if self.session(id).is_some_and(|s| s.open) { self.last.insert(id.into(), (l.screen.snapshot(), l.screen.size)); }
        // Nobody typed, so the person did not end it: something else did. A command may have done its work, so that does not count
        let killed = code != 0 && self.session(id).is_some_and(|s| s.open && s.remote.is_none() && s.agent != Agent::Command) && now() - l.began > SETTLED && now() - l.typed > TYPED;
        if killed { log(&self.home, &format!("a session was ended from outside, with code {code}")) }
        let cut = killed || self.quitting || win::shutting_down(); // it did not fail: shellBay or Windows ended it
        self.change(id, true, |s| {
            s.midway = cut && s.status == Status::Working;
            (s.status, s.note, s.ended_at, s.exit_code) = (Status::Ended, String::new(), Some(now()), (!cut).then_some(code));
            s.interrupted |= cut;
            s.resumes_at = None;
            if let Some(r) = &mut s.remote {
                r.lost = !cut && code == 255; // what ssh itself ends with
                // the agent did not know the chat, so the next start begins a new one
                if !r.lost && code != 0 && now() - l.began < 10_000 { s.started = false }
            }
        });
    }

    fn flush(&mut self) {
        for (id, l) in &mut self.live {
            if l.group.is_empty() { continue }
            let text = json!({ "t": "data", "id": id, "data": std::mem::take(&mut l.group) }).to_string();
            for (p, shows) in self.peers.values() {
                if !shows.contains(id) { continue }
                p.send_text(text.clone());
                // a window that cannot keep up slows the program down instead of filling memory
                if p.backlog() > BACKLOG_HOLD && !self.held.iter().any(|h| h.0 == p.id && h.1 == *id) { l.pty.gate.hold(&p.id.to_string(), true); self.held.push((p.id, id.clone())) }
            }
        }
    }
    fn let_go(&mut self) {
        let (peers, live) = (&self.peers, &self.live);
        self.held.retain(|(p, id)| {
            let still = peers.get(p).is_some_and(|(p, _)| p.backlog() > BACKLOG_HOLD / 4);
            if !still && let Some(l) = live.get(id) { l.pty.gate.hold(&p.to_string(), false) }
            still
        });
    }

    /// Looks at every running session for what it does not report by itself. Called twice a second.
    fn watch(&mut self) {
        let at = now();
        self.tunnels.tick();
        self.sleep_tick();
        let mut closed = vec![];
        for (id, l) in self.engines.iter_mut() { if l.closing.is_some_and(|(t, _)| Instant::now() >= t) { l.closing = None; l.proc.kill(); closed.push(id.clone()) } }
        self.engines_go_on(at);
        for id in self.live.keys().cloned().collect::<Vec<_>>() {
            let Some((agent, weak)) = self.session(&id).map(|s| (s.agent, s.weak)) else { continue };
            let Some(l) = self.live.get_mut(&id) else { continue };
            if !agent.chats() && at - l.kept > KEEP && l.last_output > l.kept { l.kept = at; std::thread::spawn(keeping(&self.home, &id, &mut l.screen)); }
            if l.closing.is_some_and(|t| Instant::now() >= t) { l.closing = None; l.pty.kill(); closed.push(id.clone()) }
            let (output, mut then) = ((l.last_output > l.state.output_at).then_some(l.last_output), vec![]);
            let seen = if agent.chats() && (!l.heard || l.state.prompt.is_some() || l.stop_at > 0) { l.screen.visible() } else { String::new() };
            if !l.heard && agent.chats() {
                let asks = re!(r"(?i)\btrust\b[^\n]{0,60}\bfolder\b|\bfolder\b[^\n]{0,40}\btrust\b").is_match(&seen).unwrap_or(false);
                if asks && !l.trust { l.state.next(Signal::Prompt { text: "It asks whether to trust this folder".into(), key: None, change: None }, at) }
                if !asks && l.trust { l.state.next(Signal::Interrupt, at) }
                l.trust = asks;
            } else { l.trust = false }
            if l.state.prompt.is_some() && !l.trust {
                if re!(r"(?i)(^|\n)[^\n\w]{0,8}1\. (Yes|Allow|Approve)|esc to cancel").is_match(&seen).unwrap_or(false) { l.prompt_seen = true } else if l.prompt_seen || l.answered { then.push(Signal::PromptGone) }
            }
            // Codex says when the user stops it. Claude and Copilot do not, but their "esc to interrupt" or "ctrl+c interrupt" line goes away.
            if l.stop_at > 0 && at - l.stop_at > 1000 {
                let working = l.state.status == Status::Working && matches!(agent, Agent::Copilot | Agent::Claude);
                let stopped = working && l.state.prompt.is_none() && !re!(r"(?i)(ctrl\+c|esc) (to )?interrupt").is_match(&seen).unwrap_or(true);
                if stopped { then.push(Signal::Interrupt) }
                if stopped || !working || at - l.stop_at > 10_000 { l.stop_at = 0 }
            }
            // an agent that was sent something and never reported cannot be followed, so say so instead of guessing
            let lost = !l.heard && (weak || (l.sent_at > 0 && at - l.sent_at > 20_000 && agent.chats()));
            l.state.weak = lost;
            if lost != weak { self.change(&id, false, |s| s.weak = lost) }
            if let Some(t) = output { self.signal(&id, Signal::Output, t) }
            for x in then { self.signal(&id, x, at) }
            self.signal(&id, Signal::Tick, at);
            self.go_on(&id, at);
        }
        // what a session's wake started again ends with it
        for id in closed { self.end_restored(&id) }
    }
}
