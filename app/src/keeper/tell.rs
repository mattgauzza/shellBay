//! Chats send each other messages through shellBay. The one that gets it sees who sent it and how to answer, and the list shows that the two talk.
//! Chats that message each other are a group: any of them can send to all the others, leave, or take another out of it.
use super::{Answer, Keeper, refuse};
use crate::base::{now, text::clean_line, types::{Heard, Session, Status}};
use serde_json::{json, Value};
use std::path::Path;

/// How many chats one remembers having heard from.
const HEARD: usize = 12;
/// What a message is, at most, in characters.
const LONGEST: usize = 20_000;

/// Whether shellBay can hand it a message: one that runs as an engine, also one asleep, which a message wakes.
fn takes(s: &Session) -> bool { s.engine && s.remote.is_none() && (s.open || s.status == Status::Asleep) }

/// How many messages the agents in a group send each other, with none from Matt, before the next ones wait for him.
const GROUP_LIMIT: u32 = 10;

/// The number chosen in Settings; 0 lets them go on without one.
pub fn group_limit(home: &Path) -> u32 {
    std::fs::read_to_string(home.join("groups.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["limit"].as_u64()).map_or(GROUP_LIMIT, |n| n as u32)
}
pub fn set_group_limit(home: &Path, limit: u32) -> std::io::Result<()> { std::fs::write(home.join("groups.json"), json!({ "limit": limit }).to_string()) }

/// Names as a person lists them: "A", "A and B", "A, B and C".
fn and(names: &[&str]) -> String {
    match names { [] => String::new(), [one] => (*one).into(), [rest @ .., last] => format!("{} and {last}", rest.join(", ")) }
}

fn agent_name(s: &Session) -> &'static str { match s.agent { crate::base::types::Agent::Codex => "Codex", crate::base::types::Agent::Claude => "Claude", _ => "agent" } }

/// The text each of the others gets for a message to the whole group.
pub fn group_letter(from: &Session, others: &[&str], text: &str) -> String {
    format!("[Message from \"{}\" to the group with {}, a {} chat in shellBay, working in {}]\n\n{text}\n\n[To answer, use shellBay's send_message tool with to: \"{}\", or to: \"group\" for everyone.]", from.title, and(others), agent_name(from), from.cwd, from.title)
}

/// The text the chat gets.
pub fn letter(from: &Session, text: &str) -> String {
    let agent = agent_name(from);
    format!("[Message from \"{}\", a {agent} chat in shellBay, working in {}]\n\n{text}\n\n[To answer, use shellBay's send_message tool with to: \"{}\".]", from.title, from.cwd, from.title)
}

impl Keeper {
    /// The other chats, for an agent that wants to send one a message.
    pub(super) fn chats(&self, from: &str) -> Answer {
        let mine = self.session(from).map(|s| s.group.clone()).unwrap_or_default();
        Ok(json!(self.sessions.iter().filter(|s| s.id != from && (s.open || s.status == Status::Asleep)).map(|s| json!({ "name": s.title, "chatId": s.chat_id, "agent": s.agent, "status": s.status, "folder": s.cwd, "takesMessages": takes(s), "inGroup": !mine.is_empty() && s.group == mine })).collect::<Vec<_>>()))
    }

    /// The chats in a group that are still there.
    fn members(&self, group: &str) -> Vec<Session> {
        if group.is_empty() { return vec![] }
        self.sessions.iter().filter(|s| s.group == group && (s.open || s.status == Status::Asleep)).cloned().collect()
    }

    /// Two chats that talk are one group: one joins the other's, or the two groups become one.
    fn join(&mut self, a: &str, b: &str) -> String {
        let of = |k: &Self, id: &str| k.session(id).map(|s| s.group.clone()).filter(|g| !k.members(g).is_empty()).unwrap_or_default();
        let (ga, gb) = (of(self, a), of(self, b));
        // a new group gets an id of its own, so one that left a group never brings others back into it
        let group = if !ga.is_empty() { ga } else if !gb.is_empty() { gb.clone() } else { uuid::Uuid::new_v4().to_string() };
        let ids: Vec<String> = self.sessions.iter().filter(|s| (s.id == a || s.id == b || (!gb.is_empty() && s.group == gb)) && s.group != group).map(|s| s.id.clone()).collect();
        for id in ids { self.change(&id, true, |s| s.group = group.clone()) }
        group
    }

    /// One chat leaves its group, with what waited for it there. A group with one left ends.
    pub(super) fn quit_group(&mut self, id: &str) {
        let group = self.session(id).map(|s| s.group.clone()).unwrap_or_default();
        self.change(id, true, |s| { s.group.clear(); s.held.clear() });
        let left = self.members(&group);
        if left.len() < 2 {
            for s in left { self.change(&s.id, true, |s| s.group.clear()) }
            self.group_runs.remove(&group);
        }
    }

    /// Whether the next message in this group waits for Matt: the agents in it sent each other as many as Settings allows since he last wrote.
    fn waits(&mut self, group: &str) -> bool {
        let limit = self.group_limit();
        // what waits goes first: after a restart the count starts again, but the letters held are still there
        if self.members(group).iter().any(|s| !s.held.is_empty()) { return true }
        let n = self.group_runs.entry(group.to_owned()).or_insert(0);
        if limit > 0 && *n >= limit { return true }
        *n += 1;
        false
    }

    /// The number chosen in Settings, read once.
    pub(super) fn group_limit(&mut self) -> u32 { *self.group_limit.get_or_insert_with(|| group_limit(&self.home)) }

    /// Hands a letter to a chat, which wakes it if it sleeps.
    fn hand(&mut self, to: &str, letter: String) -> Answer {
        // one still starting gets it once it has
        if !self.engines.contains_key(to) && self.starting.contains_key(to) {
            self.told_early.entry(to.to_owned()).or_default().push(letter);
            return Ok(Value::Null)
        }
        // Only trusted inter-chat delivery enters the codec. Typed user prompts
        // and calls to the ordinary say endpoint never go through it.
        let letter = self.engines.get(to).and_then(|l| self.shadow.prepare(l.run, &letter)).unwrap_or(letter);
        match self.engine_act("say", to, &json!({ "text": letter })) { Some(Err(e)) => Err(e), _ => Ok(Value::Null) }
    }

    /// Matt wrote to a chat: its group goes on, and what waited for him goes now.
    pub(super) fn matt_wrote(&mut self, id: &str) {
        let Some(group) = self.session(id).map(|s| s.group.clone()) else { return };
        self.group_runs.remove(&group);
        let mut ids: Vec<String> = self.members(&group).into_iter().map(|s| s.id).collect();
        if !ids.iter().any(|i| i == id) { ids.push(id.to_owned()) }
        for to in ids {
            let held = self.session(&to).map(|s| s.held.clone()).unwrap_or_default();
            if held.is_empty() { continue }
            self.change(&to, true, |s| s.held.clear());
            // one that cannot take it now keeps it for the next time
            let kept: Vec<String> = held.into_iter().filter_map(|letter| self.hand(&to, letter.clone()).err().map(|_| letter)).collect();
            if !kept.is_empty() { self.change(&to, true, |s| { s.held.splice(0..0, kept); }); }
        }
    }

    /// Hands one chat's message to another, found by its name or id, or to every other chat in its group.
    pub(super) fn tell_chat(&mut self, m: &Value) -> Answer {
        let (from, to, text) = (m["from"].as_str().unwrap_or(""), m["to"].as_str().unwrap_or("").trim(), m["text"].as_str().unwrap_or("").trim());
        let Some(sender) = self.session(from).cloned() else { return refuse("Only a chat in shellBay can send a message") };
        let raw = text;
        let local = self.shadow.adaptive() && sender.remote.is_none() && !sender.cwd.is_empty();
        if local { self.vocabulary.setup.start(&self.home,false) }
        let adaptive = local && self.vocabulary.available();
        if self.shadow.joined() && !adaptive && raw.split("§A").skip(1).any(|s|s.starts_with(|c:char|c.is_ascii_digit())) {
            return refuse("AAL vocabulary is inactive. Resend in full words.")
        }
        let resolved = if adaptive {
            let Some(body) = self.vocabulary.resolve(&sender, raw) else { return refuse("Unknown or expired AAL code. Resend in full words.") };
            Some(body)
        } else { None };
        let text = resolved.as_deref().unwrap_or(raw);
        if text.is_empty() { return refuse("There is nothing to send") }
        if text.chars().count() > LONGEST { return refuse("That message is too long. Put it in a file and send where it is") }
        let (targets, group, letter) = if to.eq_ignore_ascii_case("group") {
            let others: Vec<Session> = self.members(&sender.group).into_iter().filter(|s| s.id != from && takes(s)).collect();
            if others.is_empty() { return refuse("This chat is in no group. Send a message to one chat by its name first, and the two are a group") }
            let names: Vec<&str> = others.iter().map(|s| s.title.as_str()).collect();
            let letter = group_letter(&sender, &names, text);
            (others, sender.group.clone(), letter)
        } else {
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
            let group = self.join(from, &target.id);
            (vec![target], group, letter(&sender, text))
        };
        let held = self.waits(&group);
        let wire = if adaptive && !held { self.vocabulary.wire(&sender, &letter) } else { None };
        let (said, at) = (clean_line(text, 200), now());
        let mut missed: Vec<&str> = vec![];
        for t in &targets {
            // one that waits is saved at once, so it is not lost
            self.change(&t.id, held, |s| {
                s.heard.retain(|h| h.from != from);
                s.heard.push(Heard { from: from.into(), at, said: said.clone() });
                if s.heard.len() > HEARD { s.heard.remove(0); }
                if held { s.held.push(letter.clone()) }
            });
            if !held && self.hand(&t.id, wire.as_ref().unwrap_or(&letter).clone()).is_err() { missed.push(t.title.as_str()) }
        }
        let names: Vec<&str> = targets.iter().map(|s| s.title.as_str()).filter(|n| !missed.contains(n)).collect();
        if names.is_empty() { return refuse(&format!("{} could not take it now", and(&missed))) }
        let hint = if adaptive && !held { self.vocabulary.record(&sender, raw, text) } else { String::new() };
        Ok(json!({ "hint":hint, "to": and(&names), "missed": and(&missed), "held": held, "limit": self.group_limit() }))
    }

    /// The chat that asks leaves its group.
    pub(super) fn leave_group(&mut self, from: &str) -> Answer {
        let Some(me) = self.session(from).cloned() else { return refuse("Only a chat in shellBay can leave a group") };
        if self.members(&me.group).len() < 2 { return refuse("This chat is in no group") }
        self.quit_group(from);
        Ok(Value::Null)
    }

    /// The chat that asks takes another out of its group, and tells it so.
    pub(super) fn remove_from_group(&mut self, from: &str, name: &str) -> Answer {
        let Some(me) = self.session(from).cloned() else { return refuse("Only a chat in shellBay can do that") };
        let name = name.trim();
        let Some(them) = self.members(&me.group).into_iter().find(|s| s.id != from && (s.id == name || s.title.eq_ignore_ascii_case(name))) else {
            return refuse(&format!("No chat called \"{}\" is in this chat's group", clean_line(name, 80)))
        };
        self.quit_group(&them.id);
        self.hand(&them.id, letter(&me, &format!("{} removed this chat from the group.", me.title)))?;
        Ok(json!({ "removed": them.title }))
    }
}
