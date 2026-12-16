//! What windows may ask the keeper to do.
use super::{Answer, Keeper, Refused, elsewhere::claudes, launch::{agent_of, host_ok, skips_permissions}, refuse, saved, status::{self, Signal}, tunnels::Tunnel};
use crate::{base::{asked::request, now, project::project_of, text::{clean_line, is_chat_id}, types::*, win}, re};
use serde_json::{Value, json};
use std::{path::Path, time::{Duration, Instant}};

pub const UNDO: Duration = Duration::from_secs(10);

fn text<'a>(m: &'a Value, name: &str) -> &'a str { m[name].as_str().unwrap_or("") }
fn size(m: &Value) -> Size {
    let side = |v: &Value, otherwise| v.as_u64().filter(|n| (2..=1000).contains(n)).map_or(otherwise, |n| n as u16);
    Size { cols: side(&m["cols"], 120), rows: side(&m["rows"], 30) }
}
fn done(r: Result<(), String>) -> Answer { r.map(|_| Value::Null).map_err(|e| Refused(e, "refused")) }
fn folder(cwd: &str) -> Result<String, Refused> {
    let p = Path::new(cwd);
    if !p.is_absolute() || !p.is_dir() { return Err(Refused("That folder does not exist".into(), "no-folder")) }
    let full = std::path::absolute(p).map_or_else(|_| cwd.into(), |p| p.display().to_string());
    Ok(if full.len() > 3 { full.trim_end_matches('\\').into() } else { full })
}

impl Keeper {
    pub(super) fn act(&mut self, peer: u64, m: &Value) -> Answer {
        let (what, id) = (text(m, "t"), text(m, "id").to_owned());
        match what {
            "quit" => { self.quit(); return Ok(Value::Null) }
            "create" => return self.create(m),
            "process" => return Ok(json!(self.live.get(&id).map(|l| l.pty.pid))),
            "output" => return Ok(json!(saved::screen(&self.home, &id).map(|s| s.text))),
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
            "detach" => { if let Some(p) = self.peers.get_mut(&peer) { p.1.remove(&id); } return Ok(Value::Null) }
            "write" => { self.write(&id, text(m, "data")); return Ok(Value::Null) }
            "resize" => { self.resize(&id, m); return Ok(Value::Null) }
            "reopen" | "close" | "undo" | "rename" | "move" | "seen" | "forget" | "attach" => {}
            _ => return refuse(&format!("The keeper does not know \"{}\"", clean_line(what, 40))),
        }
        let Some(s) = self.session(&id).cloned() else { return refuse("That session is no longer here") };
        match what {
            "reopen" => return self.reopen(&s, m),
            "undo" => return self.undo(&s, m),
            "close" => {
                self.last.remove(&id);
                self.change(&id, true, |s| { s.open = false; s.closed_at = Some(now()); s.status = Status::Ended });
                if let Some(l) = self.live.get_mut(&id) { l.closing.get_or_insert_with(|| Instant::now() + UNDO); }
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
            "seen" => self.signal(&id, Signal::Seen, now()),
            "forget" => {
                if let Some(l) = self.live.remove(&id) { l.pty.kill(); self.reports.forget(&id) }
                self.sessions.retain(|s| s.id != id);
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
    fn runs(&self, id: &str) -> bool { self.live.contains_key(id) || self.starting.contains_key(id) }

    fn create(&mut self, m: &Value) -> Answer {
        if m["server"].is_string() { return self.create_remote(m) }
        let (cwd, command) = (folder(text(m, "cwd"))?, text(m, "command").trim().to_owned());
        let (agent, (project, project_root)) = (agent_of(&command), project_of(Path::new(&cwd)));
        let title = match agent { Agent::Shell => "PowerShell".into(), Agent::Command => clean_line(&command, 80), Agent::Claude => "Claude".into(), Agent::Codex => "Codex".into(), Agent::Copilot => "Copilot".into() };
        let order = self.sessions.iter().map(|x| x.order).max().unwrap_or(0).max(0) + 1;
        let mut s = Session { id: uuid::Uuid::new_v4().to_string(), agent, command, cwd, project, project_root, title, status: Status::Idle, created_at: now(), order, open: true, ..Session::default() };
        let resume = !m["chatId"].is_null();
        if resume {
            let chat = text(m, "chatId");
            if !is_chat_id(chat) || !agent.chats() { return refuse("That is not a chat that can be continued") }
            if let Some(there) = self.sessions.iter().find(|x| x.agent == agent && x.chat_id.as_deref() == Some(chat)).cloned() {
                let mut m = m.clone();
                m["cwd"] = Value::Null;
                return self.reopen(&there, &m);
            }
            self.claim("", agent, chat, m["take"] == true)?;
            let title = clean_line(text(m, "title"), 80);
            if !title.is_empty() { s.title = title }
            (s.chat_id, s.started, s.title_by, s.asked) = (Some(chat.into()), true, TitleBy::Agent, request(text(m, "asked")));
        }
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
            None if self.starting.contains_key(&s.id) => status::first(s.agent),
            None => return self.reopen(s, m),
        };
        self.change(&s.id, true, |s| { s.open = true; s.closed_at = None; s.status = status });
        self.shown(&s.id)
    }

    fn reopen(&mut self, s: &Session, m: &Value) -> Answer {
        let id = &s.id;
        if self.runs(id) { return if s.open { self.shown(id) } else { self.undo(s, m) } }
        if s.remote.is_some() { self.change(id, false, |s| if let Some(r) = &mut s.remote { r.lost = false }) } else if text(m, "cwd").is_empty() { folder(&s.cwd)?; } else {
            let cwd = folder(text(m, "cwd"))?;
            let (project, root) = project_of(Path::new(&cwd));
            self.change(id, false, |s| { s.cwd = cwd; s.project = project; s.project_root = root });
        }
        let resume = s.started && if s.remote.is_some() { agent_of(&s.command).chats() } else { s.agent.chats() && s.chat_id.is_some() };
        if skips_permissions(&s.command) && m["confirm"] != true { return Err(Refused("This session was started with an option that skips permission checks".into(), "skips-permissions")) }
        if resume && s.remote.is_none() { self.claim(id, s.agent, s.chat_id.as_deref().unwrap_or(""), m["take"] == true)? }
        self.start(id, size(m), resume);
        self.shown(id)
    }

    /// Makes sure nothing else has this chat open. With "take", another Claude is ended first, unless it is busy. Its terminal window stays open.
    fn claim(&self, id: &str, agent: Agent, chat: &str, take: bool) -> Result<(), Refused> {
        if self.sessions.iter().any(|x| x.id != id && x.chat_id.as_deref() == Some(chat) && self.runs(&x.id)) { return refuse("This chat is already open in shellBay") }
        let Some(other) = (agent == Agent::Claude).then(claudes).and_then(|l| l.into_iter().find(|c| c.chat == chat)) else { return Ok(()) };
        if other.busy { return Err(Refused("This chat is working in another terminal. Wait for it to finish, then try again.".into(), "busy-elsewhere")) }
        if !take { return Err(Refused("This chat is open in another terminal".into(), "open-elsewhere")) }
        if win::end(other.pid, other.began) { Ok(()) } else { refuse("The other terminal did not let go of this chat") }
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
        if re!(r"(?i)^(\r|\x1b|\d|[yn])$").is_match(data).unwrap_or(false) { l.answered = true }
        if data == "\x1b" || data == "\x03" { l.stop_at = now() }
        if data.contains('\r') && l.sent_at == 0 { l.sent_at = now(); self.change(id, true, |s| s.started |= s.remote.is_some()) }
    }
    /// Ends every session and then this process.
    fn quit(&mut self) { if !self.quitting { self.quitting = true; self.tunnels.end_all(); for l in self.live.values() { l.pty.kill() } } }
}
