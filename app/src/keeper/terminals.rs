//! Terminals an agent opens in shellBay with its tools, such as a server it starts. They are in the list like any other, marked with the chat that opened them, and the agent can read what they printed.
use super::{Answer, Keeper, launch::agent_of, refuse};
use crate::base::{text::clean_line, types::Status};
use serde_json::{json, Value};

/// How many of its last lines a terminal is read with, unless the agent asks for another number, and the most it can ask for.
const LINES: usize = 60;
const MOST_LINES: usize = 400;

impl Keeper {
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
        let found: Vec<_> = self.sessions.iter().filter(|s| (s.open || s.status == Status::Asleep) && (s.id == name || s.title.eq_ignore_ascii_case(name))).cloned().collect();
        let t = match found.as_slice() {
            [one] => one.clone(),
            [] => return refuse(&format!("No terminal is called \"{}\"", clean_line(name, 80))),
            _ => return refuse(&format!("More than one is called \"{}\". Rename one in shellBay first", clean_line(name, 80))),
        };
        if t.agent.chats() { return refuse(&format!("\"{}\" is a chat. Send it a message instead", t.title)) }
        self.flush();
        let Some(l) = self.live.get_mut(&t.id) else { return refuse(&format!("\"{}\" is not running", t.title)) };
        let text = l.screen.text();
        let all: Vec<&str> = text.lines().collect();
        Ok(json!({ "name": t.title, "status": t.status, "text": all[all.len().saturating_sub(lines)..].join("\n") }))
    }
}
