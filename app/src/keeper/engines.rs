//! Sessions whose agent runs as an engine: what it says becomes events for the windows and the session's status.
use super::{Answer, Keeper, Msg, engine::{Allow, Ask, Event, Proc, claude::Claude, codex::Codex}, launch, log, refuse};
use crate::base::{asked::request, now, text::clean_line, types::*, win};
use serde_json::{Value, json};
use std::{collections::VecDeque, sync::atomic::{AtomicU64, Ordering}, time::Instant};

/// The last thing a reply says: its last paragraph, as the note of a turn that is done.
fn last_said(reply: &str) -> String { reply.split("\n\n").map(str::trim).filter(|p| !p.is_empty()).last().unwrap_or("").to_owned() }

/// Counts what every engine says, across their starts, so a window that loads a backlog knows which live events it already has, also after the engine was started again.
static SEQ: AtomicU64 = AtomicU64::new(0);
fn next() -> u64 { SEQ.fetch_add(1, Ordering::Relaxed) + 1 }

/// The most events a window that comes later is given.
const BACKLOG: usize = 2000;

pub enum Talk { Claude(Claude), Codex(Codex) }
impl Talk {
    fn opening(&mut self) -> Vec<String> { match self { Talk::Claude(c) => c.opening(), Talk::Codex(c) => c.opening() } }
    fn heard(&mut self, line: &str) -> (Vec<Event>, Vec<String>) { match self { Talk::Claude(c) => c.heard(line), Talk::Codex(c) => c.heard(line) } }
    fn ask(&mut self, a: Ask) -> (Vec<Event>, Vec<String>) { match self { Talk::Claude(c) => c.ask(a), Talk::Codex(c) => c.ask(a) } }
    /// Codex takes messages once its thread is there.
    fn ready(&self) -> bool { match self { Talk::Claude(_) => true, Talk::Codex(c) => c.thread().is_some() } }
    fn thread(&self) -> Option<String> { match self { Talk::Claude(_) => None, Talk::Codex(c) => c.thread().map(str::to_owned) } }
}

pub struct EngineLive {
    pub run: u64, pub proc: Proc, talk: Talk,
    /// What a window that opens it later is shown. The latest choices and settings are kept apart, so they are never cut off.
    backlog: VecDeque<Event>, choices: Option<Event>, settings: Option<Event>,
    /// The model, effort and mode last asked for in the chat, kept with it once the agent takes them.
    wants: Option<(Option<String>, Option<String>, Option<String>)>,
    /// What was asked before it could take it.
    pub(super) queued: Vec<Ask>,
    /// What it has written in this turn.
    reply: String,
    /// When it ends after being closed, and its status before, for undo.
    pub closing: Option<(Instant, Status)>,
    /// The limits it last reported, when it goes on by itself after a limit, and how often it has in a row.
    limits: Value, pub(super) wait: Option<i64>, pub(super) resumed: u8,
}

impl Keeper {
    /// The permission mode a chat's agent says it is in now, when it runs as an engine.
    pub(super) fn engine_mode(&self, id: &str) -> Option<String> {
        match &self.engines.get(id)?.settings { Some(Event::Now { mode, .. }) if !mode.is_empty() => Some(mode.clone()), _ => None }
    }
    pub(super) fn start_engine(&mut self, s: Session, resume: bool) {
        let first = self.first.remove(&s.id);
        self.runs += 1;
        let (run, me) = (self.runs, self.me.clone());
        let key = self.browser.key_for(&s.id);
        self.starting.insert(s.id.clone(), super::Starting { run, size: Size { cols: 120, rows: 30 }, waiting: vec![], early: vec![] });
        std::thread::spawn(move || {
            let made = (|| {
                let p = launch::engine_plan(s.agent, &s.command, s.chat_id.as_deref().filter(|_| resume), resume)?;
                let env = launch::env_for(&s, p.env.iter().cloned().chain([("SHELLBAY_BROWSER_KEY", key.clone())]).collect())?;
                let (a, b, x, y) = (me.clone(), me.clone(), s.id.clone(), s.id.clone());
                let proc = Proc::start(&p.file, &p.args, &s.cwd, &env, move |line| { let _ = a.send(Msg::EngineLine { id: x.clone(), run, line }); }, move |code, last| { let _ = b.send(Msg::EngineOver { id: y, run, code, last }); }).map_err(|e| e.to_string())?;
                let talk = match s.agent { Agent::Codex => Talk::Codex(Codex::new(s.cwd.clone(), s.chat_id.clone().filter(|_| resume), p.model.clone()).with_mode(launch::codex_start_mode(&s.command))), _ => { let mut c = Claude::new(); c.modes = launch::claude_modes(&s); Talk::Claude(c) } };
                Ok((proc, talk, p.chat))
            })();
            let _ = me.send(Msg::EngineStarted { id: s.id, run, made: made.map(|(proc, talk, chat)| (proc, talk, chat, first)) });
        });
    }

    pub(super) fn engine_started(&mut self, id: &str, run: u64, made: Result<(Proc, Talk, Option<String>, Option<String>), String>) {
        // one started for a session that was closed, forgotten or started again meanwhile is not kept running
        if self.starting.get(id).is_none_or(|s| s.run != run) { if let Ok((proc, ..)) = made { proc.kill() } return }
        let Some(begun) = self.starting.remove(id) else { return };
        match made {
            Err(e) => {
                log(&self.home, &format!("could not start: {e}"));
                self.change(id, true, |s| { s.status = Status::Ended; s.ended_at = Some(now()); s.note = format!("It could not be started: {}", clean_line(&e, 150)) });
            }
            Ok((proc, mut talk, chat, first)) => {
                if self.quitting || self.session(id).is_none() { proc.kill() } else {
                    for l in talk.opening() { proc.send(&l) }
                    let queued = first.into_iter().chain(self.told_early.remove(id).unwrap_or_default()).map(Ask::Say).collect();
                    self.engines.insert(id.into(), EngineLive { run, proc, talk, backlog: VecDeque::new(), choices: None, settings: None, wants: None, queued, reply: String::new(), closing: None, limits: Value::Null, wait: None, resumed: 0 });
                    if chat.is_some() { self.change(id, true, |s| s.chat_id = chat) }
                    self.flush_queued(id);
                }
            }
        }
        for m in begun.early { self.take(m) }
        for (peer, m) in begun.waiting { self.answer(peer, m) }
    }

    pub(super) fn engine_line(&mut self, id: &str, run: u64, line: &str) {
        let Some(l) = self.engines.get_mut(id).filter(|l| l.run == run) else { return };
        let (events, lines) = l.talk.heard(line);
        for x in lines { l.proc.send(&x) }
        // a chat Codex cannot open takes nothing, and its failed turn says why
        if matches!(&l.talk, Talk::Codex(c) if c.failed_to_open()) { l.queued.clear() }
        let thread = l.talk.thread();
        if thread.is_some() && self.session(id).is_some_and(|s| s.chat_id != thread) { self.change(id, true, |s| s.chat_id = thread) }
        for e in events { self.engine_event(id, e) }
        self.flush_queued(id);
    }

    pub(super) fn engine_over(&mut self, id: &str, run: u64, code: i64, last: String) {
        if self.engines.get(id).is_none_or(|l| l.run != run) { return }
        self.engines.remove(id);
        let cut = self.quitting || win::shutting_down(); // it did not fail: shellBay or Windows ended it
        self.tell(&json!({ "t": "engine", "id": id, "e": Event::Exit { code }, "n": next() }));
        self.change(id, true, |s| {
            // an end with an error code, or in the middle of its work, is shown with what it said last
            let midway = matches!(s.status, Status::Working | Status::NeedsYou);
            let shown = s.open && !cut && (code != 0 || midway);
            (s.status, s.ended_at, s.exit_code, s.asking) = (Status::Ended, Some(now()), Some(code), None);
            let why = match (code, last.trim()) { (0, "") => "It stopped in the middle of its work".into(), (0, l) => format!("It stopped: {l}"), (c, "") => format!("It stopped (code {c})"), (c, l) => format!("It stopped (code {c}): {l}") };
            (s.note, s.failed) = if shown { (clean_line(&why, 200), true) } else { (String::new(), false) };
            if cut && s.open { s.interrupted = true }
        });
        self.browser_turn_end(id);
    }

    /// Ends an engine that shellBay stops itself, and tells the windows, so what they show of it ends too.
    pub(super) fn end_engine(&mut self, id: &str) {
        let Some(l) = self.engines.remove(id) else { return };
        l.proc.kill();
        self.tell(&json!({ "t": "engine", "id": id, "e": Event::Exit { code: 0 }, "n": next() }));
    }

    /// Sends what waited for it to be able to take it.
    fn flush_queued(&mut self, id: &str) {
        let Some(l) = self.engines.get_mut(id).filter(|l| l.talk.ready() && !l.queued.is_empty()) else { return };
        for a in std::mem::take(&mut l.queued) { self.engine_ask(id, a) }
    }
    fn engine_ask(&mut self, id: &str, a: Ask) {
        let Some(l) = self.engines.get_mut(id) else { return };
        if !l.talk.ready() { return l.queued.push(a) }
        let run = l.run;
        if let Ask::Say(t) = &a && let Some(s) = self.session(id) { self.shadow.message(s, run, t) }
        // a message that begins a turn names the chat and makes it one that can be continued, also the first one it was started with
        if let Ask::Say(t) = &a && self.session(id).is_some_and(|s| s.status != Status::Working) {
            // one another chat sent is named by its words, without what shellBay put around them
            let words = crate::base::logs::letter(t).map_or_else(|| t.clone(), |(_, w)| w);
            let (asked, title) = (request(&words), clean_line(&words, 80));
            self.change(id, true, |s| { s.started = true; if !asked.is_empty() { s.asked = asked } if s.title_by == TitleBy::Default && !title.is_empty() { s.title = title } });
        }
        let Some(l) = self.engines.get_mut(id) else { return };
        let (events, lines) = l.talk.ask(a);
        for x in lines { l.proc.send(&x) }
        for e in events { self.engine_event(id, e) }
    }

    fn engine_event(&mut self, id: &str, e: Event) {
        if !self.engines.contains_key(id) { return }
        let n = next();
        self.tell(&json!({ "t": "engine", "id": id, "e": e, "n": n }));
        let Some(l) = self.engines.get_mut(id) else { return };
        match &e {
            Event::Choices { .. } => l.choices = Some(e.clone()),
            Event::Now { .. } => l.settings = Some(e.clone()),
            // one it would not take is not kept
            Event::Refused { .. } => { l.wants = None; l.backlog.push_back(e.clone()) }
            // one reply is one event for a window that comes later
            Event::Text { d } => { l.reply.push_str(d); if let Some(Event::Text { d: was }) = l.backlog.back_mut() { was.push_str(d) } else { l.backlog.push_back(e.clone()) } }
            Event::Limits { v } => l.limits = v.clone(),
            Event::Fits { .. } => {}
            _ => l.backlog.push_back(e.clone()),
        }
        while l.backlog.len() > BACKLOG { l.backlog.pop_front(); }
        // what it wrote after its last step is its reply, the rest was said along the way
        if matches!(e, Event::Turn | Event::Step { .. }) { l.reply.clear() }
        // what the chat chose, once the agent took it, goes into its command, so it starts with it when it wakes or opens again
        let codex = matches!(l.talk, Talk::Codex(_));
        let taken = if matches!(e, Event::Now { .. }) { l.wants.take() } else { None };
        let reply = l.reply.clone();
        if let Some((model, effort, mode)) = taken {
            self.change(id, true, |s| {
                if let Some(v) = model { s.command = launch::with_setting(&s.command, "--model", &v) }
                if let Some(v) = effort { s.command = if codex { launch::with_codex_effort(&s.command, &v) } else { launch::with_setting(&s.command, "--effort", &v) } }
                if let Some(v) = mode { if codex { if let Some(c) = launch::with_codex_mode(&s.command, &v) { s.command = c } } else { s.command = launch::with_setting(&s.command, "--permission-mode", &v) } }
            });
        }
        match e {
            Event::Turn => self.engine_status(id, true, Status::Working, |s| (s.note, s.failed) = (String::new(), false)),
            Event::Ask { tool, about, .. } => {
                let what = match tool.as_str() { "Bash" | "PowerShell" => format!("Asks to run {about}"), "Edit" | "Write" | "NotebookEdit" => format!("Asks to edit {about}"), "AskUserQuestion" => "Asks you a question".into(), "ExitPlanMode" => "Asks you to check its plan".into(), _ => format!("Asks to use {tool}") };
                self.engine_status(id, false, Status::NeedsYou, |s| s.note = clean_line(&what, 200))
            }
            Event::Asked { .. } => if self.engine_now(id) == Some(Status::NeedsYou) { self.engine_status(id, false, Status::Working, |s| s.note.clear()) },
            Event::TurnEnd { failed } => {
                // a turn its usage limit stopped goes on by itself when the limit ends
                let ends = self.engines.get(id).filter(|_| failed.is_some()).and_then(|l| used_up_until(&l.limits)).filter(|t| *t > crate::base::now());
                // the agent's own recap says it better than its last words
                let recap = self.recaps.remove(id);
                self.browser_turn_end(id);
                self.engine_status(id, true, Status::Done, |s| {
                    s.turns += 1;
                    (s.note, s.failed) = match failed { Some(why) => (clean_line(&why, 200), true), None => (recap.unwrap_or_else(|| clean_line(&last_said(&reply), 200)), false) };
                });
                if ends.is_some() { self.wait(id, ends) }
            }
            // the window reads limits as Claude's status line gives them
            Event::Limits { v } => { let l = as_status_line(&v); if l.as_object().is_some_and(|o| !o.is_empty()) { self.hear_limits(id, l, now()) } }
            Event::Fits { n } => self.change(id, true, |s| s.fits = Some(n)),
            _ => {}
        }
    }

    /// Asks each engine chat whose usage limit has ended to go on, once it is free to take a message.
    pub(super) fn engines_go_on(&mut self, at: i64) {
        let due: Vec<String> = self.engines.iter().filter(|(_, l)| l.closing.is_none() && l.wait.is_some_and(|w| at >= w)).map(|(id, _)| id.clone()).collect();
        for id in due {
            if !matches!(self.session(&id).map(|s| s.status), Some(Status::Done | Status::Idle)) { continue }
            if let Some(l) = self.engines.get_mut(&id) { l.wait = None; l.resumed += 1 }
            self.change(&id, true, |s| s.resumes_at = None);
            self.engine_ask(&id, Ask::Say(super::resume::ASK.into()));
        }
    }

    /// Its status, or while it is closed and can still be brought back, the one it would have.
    fn engine_now(&self, id: &str) -> Option<Status> { self.engines.get(id).and_then(|l| l.closing.map(|c| c.1)).or_else(|| self.session(id).map(|s| s.status)) }
    /// A new status. A closed session keeps still, and undo gives it the one it has by then.
    fn engine_status(&mut self, id: &str, keep: bool, status: Status, f: impl FnOnce(&mut Session)) {
        let closing = self.engines.get_mut(id).and_then(|l| l.closing.as_mut()).map(|c| c.1 = status).is_some();
        self.change(id, keep, |s| { f(s); if !closing { s.status = status } });
    }

    /// What windows ask of an engine session. None when it is not one.
    pub(super) fn engine_act(&mut self, what: &str, id: &str, m: &Value) -> Option<Answer> {
        if !matches!(what, "say" | "answer" | "set" | "stop" | "attach" | "seen") { return None }
        if what == "seen" { return self.engines.contains_key(id).then(|| { self.change(id, true, |s| if s.status == Status::Done { s.status = Status::Idle }); Ok(json!(self.session(id))) }) }
        // a message to one that sleeps wakes it, and is what it is asked first
        if what == "say" && let Some(t) = m["text"].as_str().filter(|t| !t.is_empty()) && self.session(id).is_some_and(|s| s.status == Status::Asleep) {
            self.first.insert(id.into(), t.into());
            return Some(self.wake(id, false).map(|_| Value::Null).inspect_err(|_| { self.first.remove(id); }))
        }
        let Some(l) = self.engines.get(id) else {
            // an engine session that has ended has nothing to show, and cannot be talked to
            return match what { "attach" => self.session(id).filter(|s| s.engine).map(|_| Ok(json!({ "engine": [] }))), _ => Some(refuse("It is not running")) };
        };
        let text = |n: &str| m[n].as_str().filter(|t| !t.is_empty()).map(str::to_owned);
        Some(match what {
            "attach" => Ok(json!({ "engine": l.choices.iter().chain(&l.settings).chain(&l.backlog).collect::<Vec<_>>(), "n": SEQ.load(Ordering::Relaxed) })),
            "say" => {
                let Some(t) = text("text") else { return Some(refuse("There is nothing to send")) };
                // what the person sends counts them in again, and goes instead of the request to go on
                if let Some(l) = self.engines.get_mut(id) { l.resumed = 0 }
                self.wait(id, None);
                self.engine_ask(id, Ask::Say(t));
                Ok(Value::Null)
            }
            "answer" => {
                if let Some(answers) = m["answers"].as_object() { self.engine_ask(id, Ask::Choose { ask: text("ask").unwrap_or_default(), answers: answers.clone() }); return Some(Ok(Value::Null)) }
                let allow = match m["allow"].as_str() { Some("once") => Allow::Once, Some("always") => Allow::Always, Some("deny") => Allow::Deny, _ => return Some(refuse("Answer once, always or deny")) };
                self.engine_ask(id, Ask::Answer { ask: text("ask").unwrap_or_default(), allow });
                Ok(Value::Null)
            }
            "set" => {
                if let Some(l) = self.engines.get_mut(id) { l.wants = Some((text("model"), text("effort"), text("mode"))) }
                self.engine_ask(id, Ask::Set { model: text("model"), effort: text("effort"), mode: text("mode") });
                Ok(Value::Null)
            }
            _ => { self.engine_ask(id, Ask::Stop); Ok(Value::Null) }
        })
    }
}

/// Plan limits as Claude's status line gives them, which is what the window reads, from what an engine reports: each window's percent used and when it starts over, in seconds.
pub fn as_status_line(v: &Value) -> Value {
    let mut out = serde_json::Map::new();
    let window = |used: Option<f64>, resets: &Value| used.map(|u| json!({ "used_percentage": u, "resets_at": resets }));
    // Claude: each window as a fraction, or only the one it is nearest to
    if let Some(w) = v["unifiedWindows"].as_object() {
        for (k, x) in w { if let Some(l) = window(x["utilization"].as_f64().map(|u| (u * 1000.0).round() / 10.0), &x["resetsAt"]) { out.insert(k.clone(), l); } }
    } else if let (Some(k), Some(l)) = (v["rateLimitType"].as_str(), window(v["utilization"].as_f64().map(|u| (u * 1000.0).round() / 10.0), &v["resetsAt"])) {
        out.insert(k.into(), l);
    }
    // Codex: two windows in percent, named by how long they are, as its log or its app server says it
    for x in [&v["primary"], &v["secondary"]] {
        let Some(mins) = x["windowDurationMins"].as_i64().or(x["window_minutes"].as_i64()) else { continue };
        let name = match mins { 300 => "five_hour".to_owned(), 10080 => "seven_day".to_owned(), m => format!("{m}_minutes") };
        if let Some(l) = window(x["usedPercent"].as_f64().or(x["used_percent"].as_f64()), if x["resetsAt"].is_null() { &x["resets_at"] } else { &x["resetsAt"] }) { out.insert(name, l); }
    }
    Value::Object(out)
}
#[test]
fn engine_limits_read_as_the_status_line_does() {
    let claude = json!({ "status": "allowed", "rateLimitType": "seven_day", "utilization": 0.88, "unifiedWindows": { "five_hour": { "utilization": 0.29, "resetsAt": 1797977400, "status": "allowed" }, "seven_day": { "utilization": 0.88, "resetsAt": 1798020000 } } });
    assert_eq!(as_status_line(&claude), json!({ "five_hour": { "used_percentage": 29.0, "resets_at": 1797977400 }, "seven_day": { "used_percentage": 88.0, "resets_at": 1798020000 } }));
    let one = json!({ "status": "allowed", "rateLimitType": "five_hour", "utilization": 0.5, "resetsAt": 10 });
    assert_eq!(as_status_line(&one), json!({ "five_hour": { "used_percentage": 50.0, "resets_at": 10 } }));
    let codex = json!({ "primary": { "usedPercent": 7.0, "windowDurationMins": 10080, "resetsAt": 20 }, "secondary": { "used_percent": 40.0, "window_minutes": 300, "resets_at": 30 } });
    assert_eq!(as_status_line(&codex), json!({ "seven_day": { "used_percentage": 7.0, "resets_at": 20 }, "five_hour": { "used_percentage": 40.0, "resets_at": 30 } }));
}

/// When the limits an agent reported that are used up end, in milliseconds: Claude's, rejected, and Codex's, at 100 percent.
fn used_up_until(v: &Value) -> Option<i64> {
    let mut ends: Vec<i64> = vec![];
    if v["status"] == "rejected" && let Some(t) = v["resetsAt"].as_i64() { ends.push(t) }
    if let Some(w) = v["unifiedWindows"].as_object() { ends.extend(w.values().filter(|x| x["status"] == "rejected" || x["utilization"].as_f64().is_some_and(|u| u >= 1.0)).filter_map(|x| x["resetsAt"].as_i64())) }
    for x in [&v["primary"], &v["secondary"]] {
        if x["usedPercent"].as_f64().or(x["used_percent"].as_f64()).is_some_and(|u| u >= 100.0) { if let Some(t) = x["resetsAt"].as_i64().or(x["resets_at"].as_i64()) { ends.push(t) } }
    }
    ends.into_iter().max().map(|t| t * 1000)
}

#[test]
fn a_limit_used_up_says_when_it_ends() {
    let claude = json!({ "status": "rejected", "rateLimitType": "five_hour", "resetsAt": 100, "unifiedWindows": { "five_hour": { "utilization": 1.0, "resetsAt": 100, "status": "rejected" }, "seven_day": { "utilization": 0.4, "resetsAt": 900, "status": "allowed" } } });
    assert_eq!(used_up_until(&claude), Some(100_000));
    assert_eq!(used_up_until(&json!({ "status": "rejected", "resetsAt": 70 })), Some(70_000));
    assert_eq!(used_up_until(&json!({ "status": "allowed", "utilization": 0.3, "resetsAt": 70 })), None);
    let codex = json!({ "primary": { "usedPercent": 100.0, "resetsAt": 20 }, "secondary": { "used_percent": 40.0, "resets_at": 30 } });
    assert_eq!(used_up_until(&codex), Some(20_000));
    assert_eq!(used_up_until(&json!({ "primary": { "usedPercent": 100.0, "resetsAt": 20 }, "secondary": { "used_percent": 100.0, "resets_at": 30 } })), Some(30_000), "both used up: the later");
    assert_eq!(used_up_until(&json!({})), None);
}
