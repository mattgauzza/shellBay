//! Chats send each other messages through shellBay. The one that gets it sees who sent it and how to answer, and the list shows that the two talk.
use super::{Answer, Keeper, refuse};
use crate::base::{now, text::clean_line, types::{Heard, Session, Status}};
use serde_json::{json, Value};

/// How many chats one remembers having heard from.
const HEARD: usize = 12;
/// What a message is, at most, in characters.
const LONGEST: usize = 20_000;

/// Whether shellBay can hand it a message: one that runs as an engine, also one asleep, which a message wakes.
fn takes(s: &Session) -> bool { s.engine && s.remote.is_none() && (s.open || s.status == Status::Asleep) }

/// The text the chat gets.
pub fn letter(from: &Session, text: &str) -> String {
    let agent = match from.agent { crate::base::types::Agent::Codex => "Codex", crate::base::types::Agent::Claude => "Claude", _ => "agent" };
    format!("[Message from \"{}\", a {agent} chat in shellBay, working in {}]\n\n{text}\n\n[To answer, use shellBay's send_message tool with to: \"{}\".]", from.title, from.cwd, from.title)
}

impl Keeper {
    /// The other chats, for an agent that wants to send one a message.
    pub(super) fn chats(&self, from: &str) -> Answer {
        Ok(json!(self.sessions.iter().filter(|s| s.id != from && (s.open || s.status == Status::Asleep)).map(|s| json!({ "name": s.title, "agent": s.agent, "status": s.status, "folder": s.cwd, "takesMessages": takes(s) })).collect::<Vec<_>>()))
    }

    /// Hands one chat's message to another, found by its name or id.
    pub(super) fn tell_chat(&mut self, m: &Value) -> Answer {
        let (from, to, text) = (m["from"].as_str().unwrap_or(""), m["to"].as_str().unwrap_or("").trim(), m["text"].as_str().unwrap_or("").trim());
        let Some(sender) = self.session(from).cloned() else { return refuse("Only a chat in shellBay can send a message") };
        if text.is_empty() { return refuse("There is nothing to send") }
        if text.chars().count() > LONGEST { return refuse("That message is too long. Put it in a file and send where it is") }
        let others: Vec<&Session> = self.sessions.iter().filter(|s| s.id != from && (s.open || s.status == Status::Asleep)).collect();
        let named = |s: &&&Session| s.id == to || s.title.eq_ignore_ascii_case(to);
        let found: Vec<Session> = others.iter().filter(named).map(|s| (*s).clone()).collect();
        let names = || others.iter().map(|s| s.title.as_str()).collect::<Vec<_>>().join(", ");
        let target = match found.as_slice() {
            [one] => one.clone(),
            [] if sender.title.eq_ignore_ascii_case(to) || sender.id == to => return refuse("A chat cannot send a message to itself"),
            [] => return refuse(&format!("No chat is called \"{}\". Chats: {}", clean_line(to, 80), names())),
            _ => return refuse(&format!("More than one chat is called \"{}\". Rename one in shellBay first", clean_line(to, 80))),
        };
        if !takes(&target) { return refuse(&format!("\"{}\" runs in its terminal, where shellBay cannot hand it a message", target.title)) }
        let said = clean_line(text, 200);
        let at = now();
        self.change(&target.id, false, |s| {
            s.heard.retain(|h| h.from != from);
            s.heard.push(Heard { from: from.into(), at, said });
            if s.heard.len() > HEARD { s.heard.remove(0); }
        });
        // one still starting gets it once it has
        if !self.engines.contains_key(&target.id) && self.starting.contains_key(&target.id) {
            self.told_early.entry(target.id.clone()).or_default().push(letter(&sender, text));
            return Ok(json!({ "to": target.title }))
        }
        match self.engine_act("say", &target.id, &json!({ "text": letter(&sender, text) })) {
            Some(Ok(_)) | None => Ok(json!({ "to": target.title })),
            Some(Err(e)) => Err(e),
        }
    }
}
