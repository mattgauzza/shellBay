//! Sessions that only sit there are put to sleep: their agent and what it started end, and what served a port is kept, to start again when they wake.
use super::{Keeper, Refused, Size};
use crate::base::{now, types::{Agent, Saved, Status}, win::{self, Processes}};
use crate::window::outside::{AGENTS, SHELLS};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, net::TcpListener, os::windows::process::CommandExt, path::Path, process::{Command, Stdio}, time::{Duration, Instant}};

/// How long a session waits before it sleeps, in minutes, when the person has not said.
const MINUTES: i64 = 30;
fn agent(name: &str) -> bool { AGENTS.iter().any(|a| a.0.eq_ignore_ascii_case(name)) }
fn shell(all: &Processes, p: u32) -> bool { all.name(p).is_some_and(|n| SHELLS.iter().any(|s| s.0.eq_ignore_ascii_case(n))) }
/// The agent in a session's tree, by its place rather than its name: below the shells it may be started through, the first program that is not one.
fn agent_in(all: &Processes, root: u32) -> u32 {
    const CONSOLES: [&str; 2] = ["conhost.exe", "openconsole.exe"];
    let mut at = root;
    for _ in 0..8 {
        if !shell(all, at) { return at }
        let Some(next) = all.under(at).into_iter().find(|c| all.above(*c).first() == Some(&at) && !all.name(*c).is_some_and(|n| CONSOLES.iter().any(|o| o.eq_ignore_ascii_case(n)))) else { return at };
        at = next;
    }
    at
}

/// How long a session sits before it sleeps, in milliseconds. None when sessions never sleep. What the person chose comes first, then SHELLBAY_SLEEP_MS, which tests use.
pub fn sleep_after(home: &Path) -> Option<i64> {
    let ms = chosen(home).map(|m| m * 60_000).or_else(|| std::env::var("SHELLBAY_SLEEP_MS").ok().and_then(|v| v.parse::<i64>().ok())).unwrap_or(MINUTES * 60_000);
    (ms > 0).then_some(ms)
}
fn chosen(home: &Path) -> Option<i64> { fs::read_to_string(home.join("sleep.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["minutes"].as_i64()) }
/// What the person chose, 0 for never.
pub fn minutes(home: &Path) -> i64 { chosen(home).unwrap_or(MINUTES) }
pub fn set_minutes(home: &Path, minutes: i64) -> std::io::Result<()> { fs::write(home.join("sleep.json"), json!({ "minutes": minutes.max(0) }).to_string()) }

/// The programs in a session's tree that serve a port, with what they were given. Of a program and one it started that both do, the first is enough.
/// Only what was run from a shell counts, as the agent runs a command, and what was started again when it woke: a listener the agent keeps for itself, such as a tool server, comes back with the agent.
/// Also the names of those that could not be kept, as what they were given or where could not be read.
fn serving(all: &Processes, tree: &HashSet<u32>, restored: &HashSet<u32>, agent: Option<u32>) -> (Vec<(Saved, Vec<(String, String)>)>, Vec<String>) {
    let (ports, shown) = (win::ports(), win::with_windows());
    let listens = |p: &u32| ports.get(p).is_some_and(|o| !o.is_empty());
    // a shell between it and the agent, or what was started again when it woke
    let ran = |p: u32| {
        let above = all.above(p);
        restored.contains(&p) || above.iter().any(|a| restored.contains(a)) || agent.is_some_and(|g| above.contains(&g) && above.iter().take_while(|a| **a != g).any(|a| shell(all, *a)))
    };
    // one with a window of its own is not ended, so there is nothing to bring back
    let (mut out, mut lost): (Vec<(Saved, Vec<(String, String)>)>, Vec<String>) = (vec![], vec![]);
    for p in tree.iter().copied().filter(|p| listens(p) && !shown.contains(p) && !all.name(*p).is_some_and(self::agent) && Some(*p) != agent && ran(*p) && !all.above(*p).iter().any(|a| tree.contains(a) && listens(a))) {
        let mut on: Vec<u16> = ports[&p].iter().map(|o| o.port).collect();
        on.sort_unstable();
        on.dedup();
        match (win::command_of(p), win::folder_of(p)) {
            (Some(command), Some(folder)) => out.push((Saved { command, exe: win::exe_of(p).unwrap_or_default(), folder, ports: on }, win::environment_of(p))),
            _ => lost.push(all.name(p).map_or_else(|| format!("The program on port {}", on.first().copied().unwrap_or(0)), |n| n.trim_end_matches(".exe").to_owned())),
        }
    }
    out.sort_by_key(|s| s.0.ports.clone());
    lost.sort();
    (out, lost)
}

/// What the programs to bring back were given, which can hold passwords: kept locked, so only this person can read it, until the session wakes.
fn given_file(home: &Path, id: &str) -> std::path::PathBuf { home.join("slept").join(format!("{}.bin", id.replace(['/', '\\', '.'], ""))) }
fn keep_given(home: &Path, id: &str, envs: &[Vec<(String, String)>]) {
    let Some(locked) = win::seal(json!(envs).to_string().as_bytes()) else { return };
    let _ = fs::create_dir_all(home.join("slept"));
    let _ = fs::write(given_file(home, id), locked);
}
/// Read once: it is gone afterwards.
pub(super) fn given(home: &Path, id: &str) -> Vec<Vec<(String, String)>> {
    let f = given_file(home, id);
    let got = fs::read(&f).ok().and_then(|l| win::unseal(&l)).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default();
    let _ = fs::remove_file(f);
    got
}

/// The program and what it is given, from a command line.
fn split(line: &str) -> (&str, &str) {
    let line = line.trim_start();
    if let Some(rest) = line.strip_prefix('"') { let end = rest.find('"').unwrap_or(rest.len()); return (&rest[..end], rest.get(end + 1..).unwrap_or("").trim_start()) }
    let end = line.find(char::is_whitespace).unwrap_or(line.len());
    (&line[..end], line[end..].trim_start())
}
/// Starts a program that served a port again, as it was started: the same program file, what it was given and where, without a window. It counts as the session's, as what the session runs does.
/// When it ends before its ports answer, that is said in the session.
fn restart(p: &Saved, env: Option<&Vec<(String, String)>>, id: &str, me: &std::sync::mpsc::Sender<super::Msg>) -> Result<(u32, u64), String> {
    let (first, args) = split(&p.command);
    let exe = if p.exe.is_empty() { first } else { p.exe.as_str() };
    let name = Path::new(exe).file_stem().map_or(exe.into(), |n| n.to_string_lossy().into_owned());
    let taken = |port: u16| TcpListener::bind(("127.0.0.1", port)).is_err() || std::net::TcpStream::connect_timeout(&(std::net::Ipv6Addr::LOCALHOST, port).into(), Duration::from_millis(100)).is_ok();
    // the one that was ended may still be letting go of its port
    let until = Instant::now() + Duration::from_secs(3);
    while let Some(port) = p.ports.iter().find(|port| taken(**port)) {
        if Instant::now() > until { return Err(format!("{name} could not start again: port {port} is in use.")) }
        std::thread::sleep(Duration::from_millis(100));
    }
    const NO_WINDOW: u32 = 0x0800_0000;
    const OWN_GROUP: u32 = 0x0000_0200;
    let mut c = Command::new(exe);
    if let Some(env) = env { c.env_clear().envs(env.iter().map(|(k, v)| (k, v))); }
    let mut child = c.raw_arg(args).current_dir(&p.folder).env("SHELLBAY_SESSION", id).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(NO_WINDOW | OWN_GROUP).spawn().map_err(|e| format!("{name} could not start again: {e}"))?;
    let got = (child.id(), win::started(child.id()).unwrap_or(0));
    let (me, id, ports) = (me.clone(), id.to_owned(), p.ports.clone());
    std::thread::spawn(move || {
        let answers = |port: &u16| std::net::TcpStream::connect_timeout(&(std::net::Ipv4Addr::LOCALHOST, *port).into(), Duration::from_millis(200)).is_ok() || std::net::TcpStream::connect_timeout(&(std::net::Ipv6Addr::LOCALHOST, *port).into(), Duration::from_millis(200)).is_ok();
        for _ in 0..60 {
            if child.try_wait().ok().flatten().is_some() { let _ = me.send(super::Msg::Note(id, format!("{name} stopped right after it started again."))); return }
            if ports.iter().all(answers) { return }
            std::thread::sleep(Duration::from_millis(250));
        }
    });
    Ok(got)
}

/// A chat that can be continued, that nothing waits on.
fn may_sleep(s: &crate::base::types::Session) -> bool {
    // one that goes on by itself when its limit resets waits on that, and a weak one may be asking for permission
    s.remote.is_none() && matches!(s.agent, Agent::Claude | Agent::Codex) && s.started && s.chat_id.is_some() && s.open && matches!(s.status, Status::Done | Status::Idle) && s.resumes_at.is_none() && !s.weak
}

impl Keeper {
    /// Ends what a session's wake started again.
    pub(super) fn end_restored(&mut self, id: &str) {
        // ending a tree waits for each program, which the keeper does not
        let gone = self.restored.remove(id).unwrap_or_default();
        if !gone.is_empty() { std::thread::spawn(move || for (p, b) in gone { if win::started(p) == Some(b) { win::end_tree(p) } }); }
    }
    /// Wakes a sleeping session: what served a port first, so its agent finds it, then the agent on the same chat. Nothing for one that is awake.
    /// With "take", one that runs in another terminal is taken over, as reopen does.
    pub(super) fn wake(&mut self, id: &str, take: bool) -> Result<(), Refused> {
        let Some(s) = self.session(id).filter(|s| s.status == Status::Asleep && !self.runs(&s.id)).cloned() else { return Ok(()) };
        if let Some(chat) = &s.chat_id { self.claim(id, s.agent, chat, take)? }
        let size = self.last.get(id).map_or(Size { cols: 120, rows: 30 }, |l| l.1);
        self.start(id, size, true);
        Ok(())
    }
    /// Starts again what a session kept when it went to sleep, however it starts now: woken, reopened, or moved to its terminal. What could not start is returned.
    pub(super) fn bring_back(&mut self, id: &str) -> Vec<String> {
        let Some(s) = self.session(id).filter(|s| !s.slept.is_empty() && s.remote.is_none()).cloned() else { return vec![] };
        let (mut back, mut said, envs) = (vec![], vec![], given(&self.home, id));
        for (i, p) in s.slept.iter().enumerate() { match restart(p, envs.get(i), id, &self.me) { Ok(b) => back.push(b), Err(e) => said.push(e) } }
        if !back.is_empty() { self.restored.entry(id.into()).or_default().extend(back); }
        self.change(id, false, |s| s.slept = vec![]);
        said
    }

    /// The process a running session's agent is.
    fn root(&self, id: &str) -> Option<u32> {
        self.engines.get(id).filter(|l| l.closing.is_none() && l.queued.is_empty()).map(|l| l.proc.pid).or_else(|| self.live.get(id).filter(|l| l.closing.is_none()).map(|l| l.pty.pid))
    }
    /// Everything a running session started, other than its agent: what runs under it, and what was started again for it when it woke.
    fn programs(&self, id: &str, all: &Processes) -> HashSet<u32> {
        let mut out: HashSet<u32> = self.root(id).map(|r| all.under(r)).unwrap_or_default().into_iter().collect();
        for (p, began) in self.restored.get(id).into_iter().flatten() {
            if win::started(*p) == Some(*began) { out.insert(*p); out.extend(all.under(*p)) }
        }
        out
    }

    /// Looks now and then at what sessions do, and puts to sleep the ones that only sit there.
    pub(super) fn sleep_tick(&mut self) {
        // an ask Matt left too long counts as not allowed, even when nothing asks after it
        for chat in self.browser.expired(now()) { self.change(&chat, true, |s| s.browser_ask = None) }
        // a short request between looks is use too
        if self.conn_look.elapsed() >= Duration::from_secs(5) {
            self.conn_look = Instant::now();
            let at = now();
            for (p, n) in win::connections() { if n > 0 { self.activity.busy(p, at) } }
        }
        // the setting is read again now and then, and at once after it is changed here
        if self.sleep_setting.is_none_or(|s| s.1.elapsed() >= Duration::from_secs(10)) { self.sleep_setting = Some((sleep_after(&self.home), Instant::now())) }
        let Some(after) = self.sleep_setting.and_then(|s| s.0) else { return };
        if self.sleep_look.elapsed() < Duration::from_millis((after / 3).clamp(200, 60_000) as u64) { return }
        self.sleep_look = Instant::now();
        let (all, conns, at) = (Processes::now(), win::connections(), now());
        let shown: HashSet<String> = self.showing.values().flatten().cloned().collect();
        let mut seen = vec![];
        let mut sleepy = vec![];
        for s in self.sessions.clone() {
            let Some(root) = self.root(&s.id) else { continue };
            // the agent and the shells it was started through are the session itself, which its state says enough about
            let (agent_pid, wrappers) = { let g = agent_in(&all, root); (g, all.above(g)) };
            let mut quiet = *self.idle_since.entry(s.id.clone()).or_insert(at);
            if let Some(l) = self.live.get(&s.id) { quiet = quiet.max(l.last_output).max(l.typed) }
            for p in self.programs(&s.id, &all) {
                let Some(began) = win::started(p) else { continue };
                seen.push((p, began));
                if p == agent_pid || wrappers.contains(&p) || all.name(p).is_some_and(agent) { continue }
                self.activity.seen(p, began, win::cpu_of(p).unwrap_or(0), conns.get(&p).copied().unwrap_or(0), at);
                quiet = quiet.max(self.activity.quiet_since(p, began).unwrap_or(at));
            }
            if may_sleep(&s) && !shown.contains(&s.id) && at - quiet >= after { sleepy.push(s.id) }
        }
        self.activity.forget_gone(&seen);
        for id in sleepy { self.put_to_sleep(&id) }
    }

    /// Ends a session's agent and everything it started, and keeps what served a port.
    pub(super) fn put_to_sleep(&mut self, id: &str) {
        let all = Processes::now();
        let tree = self.programs(id, &all);
        let restored: HashSet<u32> = self.restored.get(id).into_iter().flatten().filter(|(p, b)| win::started(*p) == Some(*b)).map(|r| r.0).collect();
        let (found, lost) = serving(&all, &tree, &restored, self.root(id).map(|r| agent_in(&all, r)));
        let (kept, envs): (Vec<Saved>, Vec<_>) = found.into_iter().unzip();
        keep_given(&self.home, id, &envs);
        self.end_restored(id);
        self.end_engine(id);
        if let Some(mut l) = self.live.remove(id) {
            self.reports.forget(id);
            self.last.insert(id.into(), (l.screen.snapshot(), l.screen.size));
            l.pty.kill();
        }
        // the row keeps what it said last, unless something could not be kept
        let said = (!lost.is_empty()).then(|| format!("{} could not be kept to start again when it wakes.", lost.join(", ")));
        self.change(id, true, |s| { (s.status, s.ended_at, s.asking, s.slept) = (Status::Asleep, Some(now()), None, kept); if let Some(t) = said { s.note = t } });
    }
}

#[test]
fn only_chats_that_nothing_waits_on_can_sleep() {
    use crate::base::types::Session;
    let s = Session { agent: Agent::Claude, started: true, chat_id: Some("c".into()), open: true, status: Status::Done, ..Default::default() };
    assert!(may_sleep(&s));
    assert!(!may_sleep(&Session { resumes_at: Some(1), ..s.clone() }), "it goes on by itself when its limit resets");
    assert!(!may_sleep(&Session { weak: true, ..s.clone() }), "it may be asking for permission, which cannot be seen");
    assert!(!may_sleep(&Session { status: Status::Working, ..s.clone() }));
    assert!(!may_sleep(&Session { agent: Agent::Copilot, ..s.clone() }));
}
