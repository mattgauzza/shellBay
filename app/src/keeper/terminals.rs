//! Terminals an agent opens in shellBay with its tools, such as a server it starts. They are in the list like any other, marked with the chat that opened them, and the agent can read what they printed.
use super::{Answer, Keeper, Refused, launch::agent_of, refuse};
use crate::base::{text::clean_line, types::{Session, Size, Status}};
use serde_json::{json, Value};

/// How many of its last lines a terminal is read with, unless the agent asks for another number, and the most it can ask for.
const LINES: usize = 60;
const MOST_LINES: usize = 400;

/// What a named key sends to a terminal.
fn key(name: &str) -> Option<&'static str> {
    Some(match name.trim().to_lowercase().replace(' ', "").as_str() {
        "enter" => "\r", "ctrl+c" => "\x03", "ctrl+d" => "\x04", "escape" | "esc" => "\x1b", "tab" => "\t", "backspace" => "\x7f", "space" => " ",
        "up" => "\x1b[A", "down" => "\x1b[B", "right" => "\x1b[C", "left" => "\x1b[D",
        _ => return None,
    })
}

impl Keeper {
    /// The terminal with this name or id.
    fn terminal(&self, name: &str) -> Result<Session, Refused> {
        let found: Vec<_> = self.sessions.iter().filter(|s| (s.open || s.status == Status::Asleep) && (s.id == name || s.title.eq_ignore_ascii_case(name))).cloned().collect();
        let no = |t: String| Err(Refused(t, "refused"));
        let t = match found.as_slice() {
            [one] => one.clone(),
            [] => return no(format!("No terminal is called \"{}\"", clean_line(name, 80))),
            _ => return no(format!("More than one is called \"{}\". Rename one in shellBay first", clean_line(name, 80))),
        };
        if t.agent.chats() { return no(format!("\"{}\" is a chat. Send it a message instead", t.title)) }
        Ok(t)
    }
    /// One that this chat opened. The person's own, and other chats', are theirs to work.
    fn own_terminal(&self, m: &Value) -> Result<Session, Refused> {
        let t = self.terminal(m["name"].as_str().unwrap_or("").trim())?;
        let from = m["from"].as_str().unwrap_or("");
        if from.is_empty() || t.opened_by != from { return Err(Refused(format!("This chat did not open \"{}\", so it can only read it. Open one of its own with open_terminal, or ask the person", t.title), "refused")) }
        Ok(t)
    }

    /// Types in one, and presses Enter after unless told not to, or presses one key.
    pub(super) fn type_in_terminal(&mut self, m: &Value) -> Answer {
        let t = self.own_terminal(m)?;
        if !self.live.contains_key(&t.id) { return refuse(&format!("\"{}\" is not running. restart_terminal starts it again", t.title)) }
        let words = m["text"].as_str().unwrap_or("");
        let data = match m["key"].as_str().filter(|k| !k.trim().is_empty()) {
            Some(k) => match key(k) { Some(d) => format!("{words}{d}"), None => return refuse("Press Enter, Ctrl+C, Ctrl+D, Escape, Tab, Backspace, Space or an arrow key") },
            None if words.is_empty() => return refuse("Say what to type, or which key to press"),
            None => format!("{}{}", words.replace("\r\n", "\r").replace('\n', "\r"), if m["enter"] == false { "" } else { "\r" }),
        };
        self.act(0, &json!({ "t": "write", "id": t.id, "data": data }))?;
        Ok(json!({ "name": t.title }))
    }
    /// Ends what one runs and starts it again, such as a server that must read its settings anew.
    pub(super) fn restart_terminal(&mut self, m: &Value) -> Answer {
        let t = self.own_terminal(m)?;
        if self.starting.contains_key(&t.id) { return refuse("It is still starting") }
        if let Some(l) = self.live.remove(&t.id) { l.pty.kill(); self.reports.forget(&t.id) }
        self.start(&t.id, Size { cols: 120, rows: 30 }, false);
        Ok(json!({ "name": t.title }))
    }
    /// Ends one and takes it out of the list, where the person can still bring it back.
    pub(super) fn stop_terminal(&mut self, m: &Value) -> Answer {
        let t = self.own_terminal(m)?;
        self.act(0, &json!({ "t": "close", "id": t.id }))?;
        Ok(json!({ "name": t.title }))
    }

    /// Opens one for the chat that asks, in that chat's folder unless it names another.
    pub(super) fn open_terminal(&mut self, m: &Value) -> Answer {
        let from = m["from"].as_str().unwrap_or("");
        let Some(chat) = self.session(from).cloned() else { return refuse("Only a chat in shellBay can open a terminal") };
        let command = m["command"].as_str().unwrap_or("").trim();
        if command.is_empty() { return refuse("Say what the terminal runs") }
        // a terminal runs a program; a chat with an agent is started by the person
        if agent_of(command).chats() { return refuse("A terminal cannot start another agent's chat. Send a message to a chat instead") }
        let folder = m["folder"].as_str().map(str::trim).filter(|f| !f.is_empty()).unwrap_or(&chat.cwd).to_owned();
        let name = clean_line(m["name"].as_str().unwrap_or(""), 80);
        let s = self.create(&json!({ "command": command, "cwd": folder, "title": name }))?;
        let id = s["id"].as_str().unwrap_or("").to_owned();
        self.change(&id, true, |s| s.opened_by = from.into());
        Ok(json!({ "name": self.session(&id).map(|s| s.title.clone()).unwrap_or_default(), "folder": folder }))
    }

    /// The last lines a terminal printed, found by its name or id.
    pub(super) fn read_terminal(&mut self, m: &Value) -> Answer {
        let name = m["name"].as_str().unwrap_or("").trim();
        let lines = m["lines"].as_u64().map_or(LINES, |n| (n as usize).clamp(1, MOST_LINES));
        let t = self.terminal(name)?;
        self.flush();
        let Some(l) = self.live.get_mut(&t.id) else { return refuse(&format!("\"{}\" is not running", t.title)) };
        let text = l.screen.text();
        let all: Vec<&str> = text.lines().collect();
        Ok(json!({ "name": t.title, "status": t.status, "text": all[all.len().saturating_sub(lines)..].join("\n") }))
    }
}
