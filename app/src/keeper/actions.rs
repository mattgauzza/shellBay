//! What windows may ask the keeper to do.
use super::{Answer, Keeper, Msg, Refused, elsewhere::{account_of, claudes, let_go}, launch::{agent_of, host_ok, skips_permissions}, refuse, saved, status::{self, Signal}, tunnels::Tunnel};
use crate::{base::{asked::request, now, project::project_of, text::{clean_line, is_chat_id}, types::*}, re};
use serde_json::{Value, json};
use std::{path::Path, time::{Duration, Instant}};

pub const UNDO: Duration = Duration::from_secs(10);

fn text<'a>(m: &'a Value, name: &str) -> &'a str { m[name].as_str().unwrap_or("") }
fn size(m: &Value) -> Size {
    let side = |v: &Value, otherwise| v.as_u64().filter(|n| (2..=1000).contains(n)).map_or(otherwise, |n| n as u16);
    Size { cols: side(&m["cols"], 120), rows: side(&m["rows"], 30) }
}
fn done(r: Result<(), String>) -> Answer { r.map(|_| Value::Null).map_err(|e| Refused(e, "refused")) }
/// A folder that was looked at, with the project it belongs to.
pub struct Place { cwd: String, project: String, root: String }
pub type Looked = Result<Place, Refused>;
fn place(cwd: &str) -> Looked { let cwd = folder(cwd)?; let (project, root) = project_of(Path::new(&cwd)); Ok(Place { cwd, project, root }) }
fn folder(cwd: &str) -> Result<String, Refused> {
    let p = Path::new(cwd);
    if !p.is_absolute() || !p.is_dir() { return Err(Refused("That folder does not exist".into(), "no-folder")) }
    let full = std::path::absolute(p).map_or_else(|_| cwd.into(), |p| p.display().to_string());
    Ok(if full.len() > 3 { full.trim_end_matches('\\').into() } else { full })
}

impl Keeper {
    /// The folder a request needs, and the chat another terminal has to let go of.
    fn needs(&self, m: &Value) -> Option<(String, Option<String>)> {
        let (s, command) = match text(m, "t") {
            "switch-project" => return Some((text(m, "cwd").to_owned(), None)),
            "create" | "task" if !m["server"].is_string() => {
                let agent = agent_of(text(m, "command"));
                (m["chatId"].as_str().and_then(|c| self.sessions.iter().find(|x| agent.chats() && x.agent == agent && x.chat_id.as_deref() == Some(c))), text(m, "command"))
            }
            "reopen" | "undo" => { let s = self.session(text(m, "id"))?; (Some(s), s.command.as_str()) }
            _ => return None,
        };
        if s.is_some_and(|s| s.remote.is_some() || self.runs(&s.id)) { return None }
        let own = !matches!(text(m, "t"), "create" | "task") || s.is_none();
        let cwd = Some(text(m, "cwd")).filter(|c| own && !c.is_empty()).map(str::to_owned).or_else(|| s.map(|s| s.cwd.clone())).unwrap_or_default();
        let chat = match s { Some(s) => s.chat_id.clone().filter(|_| s.started), None => m["chatId"].as_str().map(str::to_owned) };
        let sure = m["take"] == true && agent_of(command) == Agent::Claude && (s.is_none() || m["confirm"] == true || !skips_permissions(command));
        Some((cwd, chat.filter(|c| sure && !self.sessions.iter().any(|x| x.chat_id.as_ref() == Some(c) && self.runs(&x.id)))))
    }
    /// Looks at the folder on a thread of its own, because one on a network can take long to answer. Meanwhile, what is asked about that session waits.
    pub(super) fn look_first(&mut self, peer: u64, m: &Value) -> bool {
        let Some((cwd, chat)) = self.needs(m) else { return false };
        let (me, m, id) = (self.me.clone(), m.clone(), text(m, "id").to_owned());
        if !id.is_empty() { self.looking.insert(id, vec![]); }
        std::thread::spawn(move || {
            let found = place(&cwd);
            if let (Ok(_), Some(c)) = (&found, chat) { let_go(&c) }
            let _ = me.send(Msg::Looked { peer, m, found });
        });
        true
    }
    fn place(&mut self, cwd: &str) -> Looked { self.looked.take().unwrap_or_else(|| place(cwd)) }

    pub(super) fn act(&mut self, peer: u64, m: &Value) -> Answer {
        let (what, id) = (text(m, "t"), text(m, "id").to_owned());
        // what is sent to a session is something it does, which keeps it awake
        if matches!(what, "say" | "answer" | "set" | "stop" | "write") && !id.is_empty() { self.idle_since.insert(id.clone(), now()); }
        if let Some(a) = self.engine_act(what, &id, m) {
            // Matt wrote to it, so its group goes on
            if what == "say" && a.is_ok() {
                if self.shadow.joined() && let Some(s) = self.sessions.iter().find(|s| s.id == id && s.engine && s.remote.is_none()) {
                    self.shadow.input(&id, &s.cwd, text(m, "text"));
                }
                self.matt_wrote(&id)
            }
            return a
        }
        if let Some(a) = self.browser_act(peer, what, m) { return a }
        match what {
            // the beta features, with the switches of those that are on; given one and on, turns it, or one of its switches, on or off first
            "beta" => {
                let option = text(m, "option");
                if let Some(action) = m["empirical"].as_str() {
                    if text(m,"feature") != super::beta::AAL || !self.shadow.joined() {
                        return refuse("Turn on Adaptive Agent Language first")
                    }
                    match action {
                        "connect" => self.vocabulary.setup.start(&self.home,true),
                        "cancel" => self.vocabulary.setup.stop(),
                        "pricing" => super::empirical::pricing(),
                        "disconnect" => {
                            if let Err(e)=self.vocabulary.setup.disconnect(&self.home){return refuse(e)}
                            self.shadow.choose(&json!({"adaptive":false,"agentTools":false}));
                        }
                        _ => return refuse("Unknown setup action")
                    }
                }
                if let Some(on) = m["on"].as_bool() && !option.is_empty() {
                    if !self.shadow.joined() || text(m, "feature") != super::beta::AAL { return refuse("Turn this beta feature on first") }
                    let known = self.shadow.options(self.vocabulary.available()).as_array().into_iter().flatten().any(|o| o["key"] == option && (o["can"] == true || !on));
                    if !known { return refuse("This needs another switch first") }
                    if !self.shadow.choose(&json!({ option: on })) { return refuse("It is busy. Try again in a moment.") }
                } else if let Some(on) = m["on"].as_bool() {
                    if let Err(e) = super::beta::set(&self.home, text(m, "feature"), on) { return refuse(&e) }
                    if text(m, "feature") == super::beta::AAL { self.shadow.turned(on); if !on { self.vocabulary.setup.stop() } }
                }
                let mut list = super::beta::list(&self.home);
                for f in list.as_array_mut().into_iter().flatten() { if f["on"] == true && f["key"] == super::beta::AAL { f["empirical"] = self.vocabulary.setup_status(&self.home); f["options"] = self.shadow.options(self.vocabulary.available()) } }
                return Ok(list)
            }
            // a Codex chat in its terminal writes its limits in its log, which the window reads
            "heard-limits" => {
                let Some(s) = self.session(&id).filter(|s| s.agent == Agent::Codex && !s.engine).cloned() else { return Ok(Value::Null) };
                let limits: serde_json::Map<_, _> = m["limits"].as_array().into_iter().flatten().filter_map(|l| {
                    let name = match l["minutes"].as_i64()? { 300 => "five_hour".to_owned(), 10080 => "seven_day".to_owned(), n => format!("{n}_minutes") };
                    Some((name, json!({ "used_percentage": l["used"].as_f64()?, "resets_at": l["resets"].as_i64().map(|t| t / 1000) })))
                }).collect();
                if self.plans.heard(&s, &Value::Object(limits), m["at"].as_i64().unwrap_or(0).min(now())) { let m = self.plans_event(); self.tell(&m) }
                return Ok(Value::Null)
            }
            "aal-shadow" => {
                let Some(s) = self.session(&id) else { return refuse("There is no such session") };
                let s = s.clone();
                if self.shadow.joined() {
                    self.vocabulary.setup.start(&self.home,false);
                    if (m["adaptive"]==true || m["agentTools"]==true) && !self.vocabulary.available() {
                        return refuse("Empirical Starter access is required for vocabulary.")
                    }
                }
                let mut report = self.shadow.summary(s.agent, s.account.clone(), m);
                if !report.is_null() && s.engine && s.remote.is_none() { report["input"] = self.shadow.input_report(&id,&s.cwd,m); }
                if !report.is_null() { report["vocabulary"] = self.vocabulary.report(&s, self.shadow.adaptive()); }
                return if report.is_null() { refuse("Shadow tracking is unavailable") } else { Ok(report) }
            }
            "quit" => { self.quit(); return Ok(Value::Null) }
            // a newer version takes over once nothing would be cut off
            "retire" => { let free = self.live.is_empty() && self.engines.is_empty() && self.starting.is_empty() && !self.tunnels.would_stay_off(); if free { self.quit() } return Ok(json!(free)) }
            // a task is named apart, so that an older keeper, which would leave out what to ask, refuses it
            "create" | "task" => return self.create(m),
            "process" => return Ok(json!(self.live.get(&id).map(|l| l.pty.pid).or_else(|| self.engines.get(&id).map(|l| l.proc.pid)))),
            "output" => return Ok(json!(saved::screen(&self.home, &id).map(|s| s.text))),
            "resumes" => {
                if let Some(on) = m["on"].as_bool() {
                    done(super::resume::choose(&self.home, text(m, "agent"), on))?;
                    // what waits already follows the choice
                    if !on { for id in self.sessions.iter().filter(|s| s.agent.name() == text(m, "agent")).map(|s| s.id.clone()).collect::<Vec<_>>() { self.wait(&id, None) } }
                }
                return Ok(Value::Object(super::resume::choices(&self.home)));
            }
            "save-tunnel" => return done(self.tunnels.put(Tunnel { id, host: text(m, "host").into(), port: m["port"].as_u64().and_then(|n| n.try_into().ok()).unwrap_or(0), to: text(m, "to").into(), auto: m["auto"] == true })),
            "drop-tunnel" => return done(self.tunnels.forget(&id)),
            "tunnel" => return done(self.tunnels.turn(&id, m["on"] == true)),
            // the forward runs in a terminal, where ssh can ask its questions
            "tunnel-sign-in" => {
                let host = self.tunnels.get(&id).map(|t| t.host.clone()).map_err(|e| Refused(e, "refused"))?;
                done(self.tunnels.turn(&id, false))?;
                return self.create_remote(&json!({ "server": host, "tunnel": id }));
            }
            "helper" => { if let Some((p, _)) = self.peers.remove(&peer) { self.helpers.insert(peer, p); } return Ok(Value::Null) }
            // what was sent to an agent while it worked
            "asked" => { let asked = request(text(m, "text")); if self.helpers.contains_key(&peer) && !asked.is_empty() { self.change(&id, true, |s| s.asked = asked) } return Ok(Value::Null) }
            // what this window shows, which is in use: it does not go to sleep, and wakes when it is asleep
            "showing" => {
                let ids: std::collections::HashSet<String> = m["ids"].as_array().map(|l| l.iter().filter_map(Value::as_str).map(str::to_owned).collect()).unwrap_or_default();
                for id in &ids { if let Err(e) = self.wake(id, false) { self.change(id, true, |s| s.note = e.0.clone()) } }
                self.showing.insert(peer, ids);
                return Ok(Value::Null)
            }
            "aal-tool" => {
                let Some(s) = self.session(text(m,"from")).cloned() else { return refuse("Unknown chat") };
                if self.shadow.agent_tools() {self.vocabulary.setup.start(&self.home,false)}
                if !self.shadow.agent_tools() || !s.engine || !s.open || s.remote.is_some() || s.cwd.is_empty()
                    || super::tools::turned_off(&self.home).iter().any(|g| g == "chats")
                { return refuse("AAL shortcuts are inactive") }
                return self.vocabulary.tool(&s, text(m,"name"), &m["args"])
                    .map_err(|e| Refused(e.into(),"refused"))
            }
            "tell" => return self.tell_chat(m),
            "chats" => return self.chats(text(m, "from")),
            "open-terminal" => return self.open_terminal(m),
            "read-terminal" => return self.read_terminal(m),
            "type-in-terminal" => return self.type_in_terminal(m),
            "restart-terminal" => return self.restart_terminal(m),
            "stop-terminal" => return self.stop_terminal(m),
            "leave-group" => return self.leave_group(text(m, "from")),
            // the folder of the chat asking, where its artifacts are
            "chat-folder" => return self.session(text(m, "from")).map(|s| json!({ "folder": s.cwd, "command": s.command, "account": s.account })).ok_or_else(|| Refused("Only a chat that shellBay runs can use these tools".into(), "refused")),
            "recap" => {
                let (from, line) = (text(m, "from"), crate::base::text::clean_line(text(m, "text"), 200));
                if self.session(from).is_none() { return refuse("Only a chat that shellBay runs can use these tools") }
                if line.is_empty() { return refuse("The recap is empty") }
                self.recaps.insert(from.to_owned(), line.clone());
                self.change(from, true, |s| s.note = line);
                return Ok(Value::Null)
            }
            "remove-from-group" => return self.remove_from_group(text(m, "from"), text(m, "name")),
            "group-limit" => {
                if let Some(n) = m["limit"].as_u64() { super::tell::set_group_limit(&self.home, n as u32).map_err(|e| Refused(e.to_string(), "refused"))?; self.group_limit = Some(n as u32) }
                return Ok(json!({ "limit": self.group_limit() }))
            }
            "sleep-after" => {
                if let Some(n) = m["minutes"].as_i64() { super::sleep::set_minutes(&self.home, n).map_err(|e| Refused(e.to_string(), "refused"))?; self.sleep_setting = None }
                return Ok(json!({ "minutes": super::sleep::minutes(&self.home) }))
            }
            "detach" => { if let Some(p) = self.peers.get_mut(&peer) { p.1.remove(&id); } return Ok(Value::Null) }
            "write" => { self.write(&id, text(m, "data")); return Ok(Value::Null) }
            // what a session's screen shows now, for a window that does not show it, so a message can wait for it there too
            "screen" => { self.flush(); return Ok(self.live.get_mut(&id).map_or(Value::Null, |l| l.screen.read())) }
            "resize" => { self.resize(&id, m); return Ok(Value::Null) }
            "switch-project" | "reopen" | "close" | "undo" | "rename" | "move" | "leave" | "seen" | "forget" | "attach" | "mode" => {}
            _ => return refuse(&format!("The keeper does not know \"{}\"", clean_line(what, 40))),
        }
        let Some(s) = self.session(&id).cloned() else { return refuse("That session is no longer here") };
        match what {
            "reopen" => return self.reopen(&s, m),
            "undo" => return self.undo(&s, m),
            "close" => {
                self.shadow.forget_input(&id);
                self.vocabulary.forget_chat(&id);
                self.last.remove(&id);
                let was = self.session(&id).map(|s| s.status).unwrap_or_default();
                if let Some(l) = self.engines.get_mut(&id) { l.closing.get_or_insert((Instant::now() + UNDO, was)); }
                self.change(&id, true, |s| { s.open = false; s.closed_at = Some(now()); s.status = Status::Ended });
                self.browser_turn_end(&id);
                if let Some(l) = self.live.get_mut(&id) { l.closing.get_or_insert_with(|| Instant::now() + UNDO); }
                // a closed chat is out of its group, so it does not come back into it when it opens again
                self.quit_group(&id);
            }
            "rename" => {
                let title = clean_line(text(m, "title"), 80);
                if !title.is_empty() { self.change(&id, true, |s| { s.title = title; s.title_by = TitleBy::User }) }
            }
            "move" => {
                let mut list: Vec<(i64, String)> = self.sessions.iter().filter(|x| x.open && x.id != id).map(|x| (x.order, x.id.clone())).collect();
                list.sort();
                let at = list.iter().position(|x| x.1 == text(m, "before")).unwrap_or(list.len());
                list.insert(at, (0, id.clone()));
                for (i, (_, x)) in list.iter().enumerate() { self.change(x, false, |s| s.order = i as i64 + 1) }
                self.save();
            }
            // it will not be opened again together with the others
            "leave" => self.change(&id, true, |s| s.interrupted = false),
            "seen" => self.signal(&id, Signal::Seen, now()),
            "switch-project" => {
                if !s.open || s.remote.is_some() || !s.agent.chats() { return refuse("Choose an open local chat") }
                if self.starting.contains_key(&id) || self.engines.get(&id).is_some_and(|l| !l.queued.is_empty())
                    || !matches!(s.status, Status::Idle | Status::Done) || s.resumes_at.is_some() || s.weak {
                    return refuse("Wait until the chat is idle before switching projects")
                }
                if s.started && s.chat_id.is_none() { return refuse("This chat has no ID to resume yet") }
                let Place { cwd, project, root } = self.place(text(m, "cwd"))?;
                if cwd.eq_ignore_ascii_case(&s.cwd) { return self.shown(&id) }
                self.end_engine(&id);
                if let Some(l) = self.live.remove(&id) { l.pty.kill(); self.reports.forget(&id) }
                if s.cwd != cwd { self.shadow.forget_input(&id); }
                self.change(&id, true, |s| { s.cwd = cwd; s.project = project; s.project_root = root });
                self.start(&id, size(m), s.started);
                return self.shown(&id)
            }
            "mode" => return self.mode(&id, m["engine"] == true, size(m)),
            "forget" => {
                self.end_restored(&id);
                super::sleep::given(&self.home, &id);
                if let Some(l) = self.live.remove(&id) { l.pty.kill(); self.reports.forget(&id) }
                self.end_engine(&id);
                self.sessions.retain(|s| s.id != id);
                self.shadow.forget_input(&id);
                self.vocabulary.forget_chat(&id);
                self.last.remove(&id);
                saved::drop_screen(&self.home, &id);
                self.save();
                self.tell(&json!({ "t": "gone", "id": id }));
            }
            _ => self.attach(peer, &id, m),
        }
        self.shown(&id)
    }
    fn shown(&self, id: &str) -> Answer { Ok(json!(self.session(id))) }
    pub(super) fn runs(&self, id: &str) -> bool { self.live.contains_key(id) || self.engines.contains_key(id) || self.starting.contains_key(id) }

    /// Moves a chat between running as an engine and running in its terminal, on the same chat.
    fn mode(&mut self, id: &str, engine: bool, size: Size) -> Answer {
        let Some(s) = self.session(id).cloned() else { return refuse("There is no such session") };
        if s.engine == engine { return self.shown(id) }
        if engine && !super::launch::uses_engine(&s) { return refuse("This chat cannot run without its terminal") }
        if self.runs(id) && matches!(s.status, Status::Working | Status::NeedsYou) { return refuse("Stop it first, or wait until it is done") }
        if self.starting.contains_key(id) { return refuse("It is still starting") }
        self.end_engine(id);
        if let Some(l) = self.live.remove(id) { l.pty.kill(); self.reports.forget(id) }
        let resume = s.started && s.chat_id.is_some();
        self.change(id, true, |s| s.engine = engine);
        if s.open { self.start(id, size, resume) }
        self.shown(id)
    }

    pub(super) fn create(&mut self, m: &Value) -> Answer {
        if m["server"].is_string() { return self.create_remote(m) }
        let command = text(m, "command").trim().to_owned();
        let agent = agent_of(&command);
        if let Some(there) = m["chatId"].as_str().and_then(|c| self.sessions.iter().find(|x| agent.chats() && x.agent == agent && x.chat_id.as_deref() == Some(c))).cloned() {
            let mut m = m.clone();
            m["cwd"] = Value::Null;
            return self.reopen(&there, &m);
        }
        let Place { cwd, project, root: project_root } = self.place(text(m, "cwd"))?;
        // a task that runs at set times takes the place of its last run, and waits while that one is not done
        if let Some(s) = m["after"].as_str().and_then(|i| self.session(i)).filter(|s| s.open).cloned() {
            if self.runs(&s.id) && matches!(s.status, Status::Working | Status::Running | Status::Quiet) { return refuse("The last run is still going") }
            if self.runs(&s.id) && s.status == Status::NeedsYou { return refuse("The last run is waiting for you") }
            self.act(0, &json!({ "t": "close", "id": s.id }))?;
        }
        let title = match agent { Agent::Shell => "PowerShell".into(), Agent::Command => clean_line(&command, 80), Agent::Claude => "Claude".into(), Agent::Codex => "Codex".into(), Agent::Copilot => "Copilot".into() };
        let order = self.sessions.iter().map(|x| x.order).max().unwrap_or(0).max(0) + 1;
        let mut s = Session { id: uuid::Uuid::new_v4().to_string(), agent, command, cwd, project, project_root, title, status: Status::Idle, created_at: now(), order, open: true, ..Session::default() };
        let resume = !m["chatId"].is_null();
        if resume {
            let chat = text(m, "chatId");
            if !is_chat_id(chat) || !agent.chats() { return refuse("That is not a chat that can be continued") }
            self.claim("", agent, chat, m["take"] == true)?;
            let title = clean_line(text(m, "title"), 80);
            if !title.is_empty() { s.title = title }
            if agent == Agent::Claude { s.account = account_of(chat) }
            (s.chat_id, s.started, s.title_by, s.asked) = (Some(chat.into()), true, TitleBy::Agent, request(text(m, "asked")));
        }
        else if agent == Agent::Claude && let Some(name) = m["account"].as_str() {
            if crate::base::home::homes().of_account(name).is_none() { return refuse("That Claude account is not on this PC") }
            s.account = Some(name.into());
        }
        (s.engine, s.engine_ok) = (super::launch::uses_engine(&s), super::launch::uses_engine(&s));
        let (prompt, name) = (text(m, "prompt").trim(), clean_line(text(m, "title"), 80));
        if !resume && !name.is_empty() { (s.title, s.title_by) = (name, TitleBy::User) }
        if !resume && agent.chats() && !prompt.is_empty() { s.asked = request(prompt); self.first.insert(s.id.clone(), prompt.into()); }
        let id = s.id.clone();
        self.tell(&json!({ "t": "session", "session": s }));
        self.sessions.push(s);
        self.save();
        self.start(&id, size(m), resume);
        self.shown(&id)
    }

    fn create_remote(&mut self, m: &Value) -> Answer {
        let [host, command, folder] = ["server", "command", "cwd"].map(|n| text(m, n).trim().to_owned());
        if !host_ok(&host) { return refuse("Type the server as in your SSH settings, or as name@address") }
        if command.len() > 4000 || folder.len() > 1000 || [&command, &folder].iter().any(|t| t.contains(char::is_control)) { return refuse("That cannot be run on a server") }
        let tunnel = Some(text(m, "tunnel").to_owned()).filter(|t| !t.is_empty());
        let title = if command.is_empty() { host.clone() } else { clean_line(&command, 80) };
        let s = Session {
            id: uuid::Uuid::new_v4().to_string(), agent: Agent::Command, title, command, cwd: if folder.is_empty() { "~".into() } else { folder.clone() },
            project: host.clone(), project_root: format!("ssh://{host}"), remote: Some(Remote { host, folder, tunnel, ..Remote::default() }),
            created_at: now(), order: self.sessions.iter().map(|x| x.order).max().unwrap_or(0).max(0) + 1, open: true, ..Session::default()
        };
        let id = s.id.clone();
        self.tell(&json!({ "t": "session", "session": s }));
        self.sessions.push(s);
        self.save();
        self.start(&id, size(m), false);
        self.shown(&id)
    }

    fn undo(&mut self, s: &Session, m: &Value) -> Answer {
        let status = match self.live.get_mut(&s.id) {
            Some(l) => { l.closing = None; l.state.status }
            None if let Some(l) = self.engines.get_mut(&s.id) => l.closing.take().map_or(Status::Idle, |(_, was)| was),
            None if self.starting.contains_key(&s.id) => status::first(s.agent),
            None => return self.reopen(s, m),
        };
        self.change(&s.id, true, |s| { s.open = true; s.closed_at = None; s.status = status });
        self.shown(&s.id)
    }

    fn reopen(&mut self, s: &Session, m: &Value) -> Answer {
        let id = &s.id;
        if s.status == Status::Asleep { self.wake(id, m["take"] == true)?; return self.shown(id) }
        if self.runs(id) { return if s.open { self.shown(id) } else { self.undo(s, m) } }
        if s.remote.is_some() { self.change(id, false, |s| if let Some(r) = &mut s.remote { r.lost = false }) } else if text(m, "cwd").is_empty() { self.place(&s.cwd)?; } else {
            let Place { cwd, project, root } = self.place(text(m, "cwd"))?;
            if s.cwd != cwd { self.shadow.forget_input(id); }
            self.change(id, false, |s| { s.cwd = cwd; s.project = project; s.project_root = root });
        }
        let resume = s.started && if s.remote.is_some() { agent_of(&s.command).chats() } else { s.agent.chats() && s.chat_id.is_some() };
        if skips_permissions(&s.command) && m["confirm"] != true { return Err(Refused("This session was started with an option that skips permission checks".into(), "skips-permissions")) }
        if resume && s.remote.is_none() { self.claim(id, s.agent, s.chat_id.as_deref().unwrap_or(""), m["take"] == true)? }
        self.start(id, size(m), resume);
        self.shown(id)
    }

    /// Makes sure nothing else has this chat open. With "take", another Claude was ended already, unless it is busy. Its terminal window stays open.
    pub(super) fn claim(&self, id: &str, agent: Agent, chat: &str, take: bool) -> Result<(), Refused> {
        if self.sessions.iter().any(|x| x.id != id && x.chat_id.as_deref() == Some(chat) && self.runs(&x.id)) { return refuse("This chat is already open in shellBay") }
        let Some(other) = (agent == Agent::Claude).then(claudes).and_then(|l| l.into_iter().find(|c| c.chat == chat)) else { return Ok(()) };
        if other.busy { return Err(Refused("This chat is working in another terminal. Wait for it to finish, then try again.".into(), "busy-elsewhere")) }
        if !take { return Err(Refused("This chat is open in another terminal".into(), "open-elsewhere")) }
        refuse("The other terminal did not let go of this chat")
    }

    fn attach(&mut self, peer: u64, id: &str, m: &Value) {
        self.flush(); // what came before belongs to the snapshot
        self.resize(id, m);
        if !self.live.contains_key(id) && !self.last.contains_key(id) && let Some(s) = saved::screen(&self.home, id) { self.last.insert(id.into(), (s.data, Size { cols: s.cols, rows: s.rows })); }
        let Some((p, shows)) = self.peers.get_mut(&peer) else { return };
        let (data, size) = match (self.live.get_mut(id), self.last.get(id)) {
            (Some(l), _) => { shows.insert(id.into()); (l.screen.snapshot(), l.screen.size) }
            (None, Some(l)) => l.clone(),
            _ => return,
        };
        p.send(&json!({ "t": "snapshot", "id": id, "data": data, "cols": size.cols, "rows": size.rows }));
    }
    fn resize(&mut self, id: &str, m: &Value) {
        let (Some(l), to) = (self.live.get_mut(id), size(m)) else { return };
        if to != l.screen.size && !m["cols"].is_null() { l.pty.resize(to); l.screen.resize(to) }
    }
    fn write(&mut self, id: &str, data: &str) {
        let Some(l) = self.live.get_mut(id) else { return };
        l.pty.write(data);
        l.typed = now();
        // sending something is doing something in it. A key a terminal sends by itself is not
        if data.contains('\r') { self.waking.remove(id); }
        let cancels = super::resume::types(data);
        if cancels { l.resumed = 0 }
        if re!(r"(?i)^(\r|\x1b|\d|[yn])$").is_match(data).unwrap_or(false) { l.answered = true }
        if data == "\x1b" || data == "\x03" { l.stop_at = now() }
        if cancels { self.wait(id, None) }
        let Some(l) = self.live.get_mut(id) else { return };
        if data.contains('\r') && l.sent_at == 0 { l.sent_at = now(); self.change(id, true, |s| s.started |= s.remote.is_some()) }
    }
    /// Ends every session and then this process.
    fn quit(&mut self) { if !self.quitting { self.quitting = true; self.tunnels.end_all(); for l in self.live.values() { l.pty.kill() } for l in self.engines.values() { l.proc.kill() } } }
}
