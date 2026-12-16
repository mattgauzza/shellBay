//! Port forwards to servers, run by Windows' own ssh. They listen on this PC only.
use super::{Msg, launch::{host_ok, ssh}};
use crate::{base::{home::{NO_WINDOW, write_whole}, text::clean_line}, re};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, io::{BufRead, BufReader}, mem::zeroed, os::windows::{io::AsRawHandle, process::CommandExt}, path::{Path, PathBuf}, process::{Child, Command, Stdio}, ptr::null, sync::{Arc, Mutex, mpsc::Sender}, time::{Duration, Instant}};
use windows_sys::Win32::{Foundation::{CloseHandle, HANDLE}, System::JobObjects::*};

/// Pauses between tries, in seconds. The last one repeats.
const PAUSES: [u64; 6] = [1, 2, 5, 10, 30, 60];
/// After this long without trouble, the pauses begin again from the shortest.
const STEADY: Duration = Duration::from_secs(60);
/// It never asks anything, because nobody would see the question.
const OPTIONS: [&str; 15] = ["-N", "-T", "-v", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];

#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Tunnel {
    pub id: String,
    pub host: String,
    /// On this PC.
    pub port: u16,
    /// As the server sees it, such as "localhost:5432".
    pub to: String,
    /// Connects when shellBay starts.
    pub auto: bool,
}
#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State { Off, Connecting, On, Waiting, SignIn, Changed, Failed }

pub type Running = Arc<Mutex<Child>>;
pub enum Said { Began(Running), Up, Over(State, String) }

struct One { t: Tunnel, state: State, note: String, child: Option<Running>, run: u64, tries: usize, next: Option<Instant>, up: Option<Instant> }
pub struct Tunnels { file: PathBuf, all: Vec<One>, me: Sender<Msg>, job: Arc<Job>, runs: u64, pub changed: bool }

/// Ends what is in it when the keeper ends, however that happens.
struct Job(HANDLE);
unsafe impl Send for Job {}
unsafe impl Sync for Job {}
impl Job {
    fn new() -> Self {
        unsafe {
            let j = CreateJobObjectW(null(), null());
            let mut i: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            i.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(j, JobObjectExtendedLimitInformation, (&raw const i).cast(), size_of_val(&i) as u32);
            Self(j)
        }
    }
}
impl Drop for Job { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }

/// What ssh's last words mean, and what to tell the person.
fn meaning(lines: &[String], t: &Tunnel) -> (State, String) {
    let has = |p: &str| lines.iter().any(|l| l.contains(p));
    if has("REMOTE HOST IDENTIFICATION HAS CHANGED") { return (State::Changed, format!("{} has a different identity than before. It may have been set up again, or something may be pretending to be it.", t.host)) }
    if has("bind [") || has("cannot listen to port") || has("Address already in use") { return (State::Failed, format!("Port {} on this PC is already in use", t.port)) }
    if has("Host key verification failed") || has("host key is known") { return (State::SignIn, "This PC has not connected to this server before".into()) }
    if has("Permission denied") { return (State::SignIn, "The server wants a password, or a key that needs one".into()) }
    if has("Could not resolve hostname") { return (State::Waiting, "The server was not found".into()) }
    (State::Waiting, lines.iter().rev().find(|l| !l.trim().is_empty()).map_or_else(|| "The connection ended".into(), |l| clean_line(l, 160)))
}

/// ssh talking to itself, or one connection through the forward that failed. Not why it ended.
fn chatter(l: &str) -> bool { ["debug", "channel ", "Authenticated to", "OpenSSH_"].iter().any(|p| l.starts_with(p)) }

pub fn forward(t: &Tunnel) -> [String; 2] { ["-L".into(), format!("127.0.0.1:{}:{}", t.port, t.to)] }

/// One try, from start to end. Runs on a thread of its own.
fn attempt(t: &Tunnel, job: &Job, say: impl Fn(Said)) {
    let made = ssh().and_then(|exe| {
        Command::new(exe).args(OPTIONS).args(forward(t)).arg("--").arg(&t.host).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).creation_flags(NO_WINDOW).spawn().map_err(|e| e.to_string())
    });
    let mut child = match made { Ok(c) => c, Err(e) => return say(Said::Over(State::Failed, e)) };
    unsafe { AssignProcessToJobObject(job.0, child.as_raw_handle()); }
    let (err, mut words) = (child.stderr.take(), vec![]);
    let child = Arc::new(Mutex::new(child));
    say(Said::Began(child.clone()));
    for l in err.into_iter().flat_map(|e| BufReader::new(e).split(b'\n')).map_while(Result::ok) {
        let l = String::from_utf8_lossy(&l).trim_end().to_owned();
        if l.contains("forwarding listening on") { say(Said::Up) } else if !chatter(&l) { words.push(l); if words.len() > 40 { words.remove(0); } }
    }
    let _ = child.lock().unwrap().wait();
    let (state, note) = meaning(&words, t);
    say(Said::Over(state, note));
}

impl Tunnels {
    pub fn read(home: &Path, me: Sender<Msg>) -> Self {
        let file = home.join("tunnels.json");
        let saved: Option<Vec<Tunnel>> = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok());
        if saved.is_none() && file.exists() { let _ = fs::rename(&file, home.join(format!("tunnels.damaged-{}.json", crate::base::now()))); }
        let mut all = Self { file, all: vec![], me, job: Arc::new(Job::new()), runs: 0, changed: false };
        for t in saved.into_iter().flatten().filter_map(|t| checked(t).ok()) { let auto = t.auto; all.add(t); if auto { all.begin(all.all.len() - 1) } }
        all
    }
    fn add(&mut self, t: Tunnel) { self.all.push(One { t, state: State::Off, note: String::new(), child: None, run: 0, tries: 0, next: None, up: None }) }
    fn at(&self, id: &str) -> Result<usize, String> { self.all.iter().position(|o| o.t.id == id).ok_or_else(|| "That port forward is no longer here".into()) }
    pub fn get(&self, id: &str) -> Result<&Tunnel, String> { self.at(id).map(|i| &self.all[i].t) }
    fn save(&mut self) -> Result<(), String> {
        self.changed = true;
        write_whole(&self.file, &json!(self.all.iter().map(|o| &o.t).collect::<Vec<_>>()).to_string()).map_err(|e| format!("It could not be saved: {e}"))
    }
    pub fn list(&self) -> Value {
        Value::Array(self.all.iter().map(|o| { let mut v = json!(o.t); v["state"] = json!(o.state); v["note"] = json!(o.note); v }).collect())
    }
    /// One that is on, or trying to be, keeps the keeper running.
    pub fn active(&self) -> bool { self.all.iter().any(|o| o.child.is_some() || matches!(o.state, State::Connecting | State::On | State::Waiting)) }

    /// One that was turned on by hand, and would not come back by itself in the next keeper.
    pub fn would_stay_off(&self) -> bool { self.all.iter().any(|o| !o.t.auto && o.state != State::Off) }

    /// Adds one, or changes the one with the same ID.
    pub fn put(&mut self, t: Tunnel) -> Result<(), String> {
        let t = checked(t)?;
        if self.all.iter().any(|o| o.t.port == t.port && o.t.id != t.id) { return Err(format!("Another port forward already uses port {}", t.port)) }
        match self.at(&t.id) {
            Ok(i) => { let on = self.all[i].state != State::Off; self.end(i); self.all[i].t = t; if on { self.begin(i) } }
            Err(_) => { self.add(Tunnel { id: uuid::Uuid::new_v4().to_string(), ..t }); self.begin(self.all.len() - 1) }
        }
        self.save()
    }
    pub fn forget(&mut self, id: &str) -> Result<(), String> { let i = self.at(id)?; self.end(i); self.all.remove(i); self.save() }
    pub fn turn(&mut self, id: &str, on: bool) -> Result<(), String> { let i = self.at(id)?; self.end(i); if on { self.begin(i) } Ok(()) }
    pub fn end_all(&mut self) { for i in 0..self.all.len() { self.end(i) } }

    fn set(&mut self, i: usize, state: State, note: String) { let o = &mut self.all[i]; if o.state != state || o.note != note { o.state = state; o.note = note; self.changed = true } }
    fn end(&mut self, i: usize) {
        let o = &mut self.all[i];
        (o.run, o.next, o.up, o.tries) = (0, None, None, 0); // what its ssh still says is not heard
        if let Some(c) = o.child.take() { let _ = c.lock().unwrap().kill(); }
        self.set(i, State::Off, String::new());
    }
    fn begin(&mut self, i: usize) {
        self.runs += 1;
        let (run, t, me, job) = (self.runs, self.all[i].t.clone(), self.me.clone(), self.job.clone());
        let o = &mut self.all[i];
        (o.run, o.next, o.up) = (run, None, None);
        // while it tries again, the reason it failed stays in view
        let note = if o.tries > 0 { o.note.clone() } else { String::new() };
        self.set(i, State::Connecting, note);
        std::thread::spawn(move || attempt(&t, &job, |said| { let _ = me.send(Msg::Tunnel { id: t.id.clone(), run, said }); }));
    }

    pub fn heard(&mut self, id: &str, run: u64, said: Said) {
        let Some(i) = self.at(id).ok().filter(|i| self.all[*i].run == run) else { if let Said::Began(c) = said { let _ = c.lock().unwrap().kill(); } return };
        match said {
            Said::Began(c) => self.all[i].child = Some(c),
            Said::Up => { self.all[i].up = Some(Instant::now()); self.set(i, State::On, String::new()) }
            Said::Over(state, note) => {
                let o = &mut self.all[i];
                o.child = None;
                if o.up.take().is_some_and(|u| u.elapsed() > STEADY) { o.tries = 0 }
                if state == State::Waiting { o.next = Some(Instant::now() + Duration::from_secs(PAUSES[o.tries.min(PAUSES.len() - 1)])); o.tries += 1 }
                self.set(i, state, note)
            }
        }
    }
    /// Tries again what has waited long enough.
    pub fn tick(&mut self) { for i in 0..self.all.len() { if self.all[i].next.is_some_and(|t| Instant::now() >= t) { self.begin(i) } } }
}

fn checked(mut t: Tunnel) -> Result<Tunnel, String> {
    (t.host, t.to) = (t.host.trim().into(), t.to.trim().into());
    if !host_ok(&t.host) { return Err("Type the server as in your SSH settings, or as name@address".into()) }
    if re!(r"^\d+$").is_match(&t.to).unwrap_or(false) { t.to = format!("localhost:{}", t.to) }
    let port = re!(r"^[A-Za-z0-9][A-Za-z0-9_.-]*:(\d{1,5})$").captures(t.to.as_str()).ok().flatten().and_then(|c| c[1].parse::<u16>().ok());
    if t.port == 0 || port.is_none_or(|p| p == 0) { return Err("Type a port from 1 to 65535".into()) }
    Ok(t)
}

#[test]
fn what_ssh_says_is_understood() {
    let t = Tunnel { host: "box".into(), port: 5432, ..Tunnel::default() };
    let m = |l: &str| meaning(&[l.to_owned()], &t).0;
    assert_eq!(m("@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @"), State::Changed);
    assert_eq!(m("matt@box: Permission denied (publickey,password)."), State::SignIn);
    assert_eq!(m("bind [127.0.0.1]:80: Permission denied"), State::Failed);
    assert_eq!(m("No ED25519 host key is known for box and you have requested strict checking."), State::SignIn);
    assert_eq!(meaning(&["ssh: connect to host box port 22: Connection refused".into()], &t), (State::Waiting, "ssh: connect to host box port 22: Connection refused".into()));
}
#[test]
fn a_port_forward_is_checked() {
    let c = |host: &str, port, to: &str| checked(Tunnel { host: host.into(), port, to: to.into(), ..Tunnel::default() }).map(|t| t.to).ok();
    assert_eq!(c("me@box", 1, "5432").as_deref(), Some("localhost:5432"));
    assert_eq!(c("box", 1, "db.local:5432").as_deref(), Some("db.local:5432"));
    for (h, p, t) in [("-oProxyCommand=calc", 1, "1"), ("box", 0, "1"), ("box", 1, "0"), ("box", 1, "a:99999"), ("box", 1, "a b:1"), ("a b", 1, "1")] { assert_eq!(c(h, p, t), None, "{h} {p} {t}") }
}
