//! What the keeper knows about the browser built into shellBay's window: the window's pipe, each chat's key, and what waits for Matt to allow.
//! It only keeps track; the tools talk to the window's own pipe, so the keeper never waits on a page.
use super::{Answer, Keeper, refuse};
use crate::base::{now, types::{Agent, BrowserAsk}};
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path};

/// The Browser tab setting: on unless this file is in shellBay's home.
pub fn on(home: &Path) -> bool { !home.join("browser-off").exists() }

/// What a browser tool says while no shellBay window is there to hold the browser.
pub const CLOSED: &str = "shellBay's window is closed, so the browser isn't there. Ask the person to open shellBay.";

/// The most of an ask that a card shows. A task for later can be long, and all of it is shown, so nothing is allowed unseen.
pub const MOST_ASKED: usize = 8000;
/// How long an ask waits for Matt before it counts as not allowed.
pub const ASK_WAIT: i64 = 5 * 60 * 1000;

/// shellBay's window, which holds the browser, and the pipe that reaches it. window is always 0 now; it stays for the tools' answer shape.
#[derive(Clone, Debug, PartialEq)]
pub struct Panel { pub pipe: String, pub window: u64 }

/// What a chat may do now.
#[derive(Debug, PartialEq)]
pub enum Check { Go(Panel), Ask(String) }

struct Ask { chat: String, at: i64, allowed: Option<bool> }

#[derive(Default)]
pub struct State {
    /// Each browser pipe, with the keeper connection it came on, so the keeper can tell it things.
    pub hosts: HashMap<String, u64>,
    pub panel: Option<Panel>,
    keys: HashMap<String, String>,
    asks: HashMap<String, Ask>,
}

fn fresh() -> String { crate::base::text::hex(&crate::base::text::random(16)) }

impl State {
    /// A chat's key, given to its tools so no other program can drive the browser as that chat.
    pub fn key_for(&mut self, chat: &str) -> String { self.keys.entry(chat.to_owned()).or_insert_with(fresh).clone() }
    /// shellBay's window says it holds the browser, on this pipe. The newest window to say so is the one agents use.
    pub fn host(&mut self, pipe: &str, peer: u64) {
        self.hosts.insert(pipe.to_owned(), peer);
        self.panel = Some(Panel { pipe: pipe.to_owned(), window: 0 });
    }
    /// A window's connection ended: its pipe goes, and with it the browser if that was the one in use.
    pub fn host_left(&mut self, peer: u64) {
        self.hosts.retain(|_, p| *p != peer);
        if self.panel.as_ref().is_some_and(|p| !self.hosts.contains_key(&p.pipe)) { self.panel = self.hosts.keys().next().map(|pipe| Panel { pipe: pipe.clone(), window: 0 }) }
    }

    /// Whether chat may do cmd now. password is true when it would type into a password field; frees is true when its setting lets it change things without asking.
    #[allow(clippy::too_many_arguments)]
    pub fn check(&mut self, now: i64, on: bool, chat: &str, key: &str, cmd: &str, password: bool, frees: bool) -> Result<Check, String> {
        if !on { return Err("The Browser tab is off in shellBay's settings.".into()) }
        if key.is_empty() || self.keys.get(chat).map(String::as_str) != Some(key) { return Err("Only a chat that shellBay runs can use its browser.".into()) }
        let panel = self.panel.clone().ok_or(CLOSED)?;
        if password || (matches!(cmd, "click" | "type" | "select" | "upload" | "key") && !frees) {
            let id = fresh();
            self.asks.insert(id.clone(), Ask { chat: chat.to_owned(), at: now, allowed: None });
            return Ok(Check::Ask(id))
        }
        Ok(Check::Go(panel))
    }
    /// An ask about something other than the browser, such as a task for later, on the same card.
    pub fn ask_about(&mut self, now: i64, chat: &str, key: &str) -> Result<String, String> {
        if key.is_empty() || self.keys.get(chat).map(String::as_str) != Some(key) { return Err("Only a chat that shellBay runs can use these tools.".into()) }
        let id = fresh();
        self.asks.insert(id.clone(), Ask { chat: chat.to_owned(), at: now, allowed: None });
        Ok(id)
    }
    /// What Matt said to an ask: allow, deny, or waiting. One left for ASK_WAIT counts as deny. An answered one is forgotten once read.
    pub fn asked(&mut self, now: i64, chat: &str, key: &str, ask: &str) -> Result<&'static str, String> {
        if self.keys.get(chat).map(String::as_str) != Some(key) { return Err("Only a chat that shellBay runs can use its browser.".into()) }
        let a = self.asks.get(ask).filter(|a| a.chat == chat).ok_or("That ask is not waiting anymore.")?;
        let said = match a.allowed { Some(true) => "allow", Some(false) => "deny", None if now - a.at > ASK_WAIT => "deny", None => return Ok("waiting") };
        self.asks.remove(ask);
        Ok(said)
    }
    /// Matt's answer. Gives the chat it was for.
    pub fn allow(&mut self, ask: &str, yes: bool) -> Option<String> { let a = self.asks.get_mut(ask)?; a.allowed = Some(yes); Some(a.chat.clone()) }
    /// The asks of a chat still waiting, as when its turn ends: they count as not allowed.
    pub fn turn_end(&mut self, chat: &str) { for a in self.asks.values_mut().filter(|a| a.chat == chat && a.allowed.is_none()) { a.allowed = Some(false) } }
    /// The asks waiting longer than ASK_WAIT, which now count as not allowed. Gives their chats.
    pub fn expired(&mut self, now: i64) -> Vec<String> {
        self.asks.values_mut().filter(|a| a.allowed.is_none() && now - a.at > ASK_WAIT).map(|a| { a.allowed = Some(false); a.chat.clone() }).collect()
    }
}

/// What browser-check answers when a chat may go ahead: the window's pipe, and the chat's folder, the only place its file pages may come from.
fn go_answer(p: &Panel, chat: &str, folder: &str) -> Value { json!({ "pipe": p.pipe, "window": p.window, "chat": chat, "folder": folder }) }

/// Whether a chat's permission setting lets it change things without asking, so clicks and typing need no ask either.
pub fn edits_without_asking(command: &str, mode: Option<&str>) -> bool {
    let set = mode.map(str::to_owned).or_else(|| { let w: Vec<&str> = command.split_whitespace().collect(); w.iter().position(|x| *x == "--permission-mode").and_then(|i| w.get(i + 1)).map(|m| m.to_string()) });
    super::launch::skips_permissions(command) || set.is_some_and(|m| matches!(m.as_str(), "acceptEdits" | "bypassPermissions" | "auto" | ":workspace" | ":danger-full-access"))
}

/// Whether a chat runs anything without asking. Less than that, such as only editing files, does not let it act later on its own.
fn runs_without_asking(command: &str, mode: Option<&str>) -> bool {
    match mode { Some(m) => matches!(m, "bypassPermissions" | ":danger-full-access"), None => super::launch::skips_permissions(command) }
}

/// Whether a Claude chat asks the person before it runs a command, so that a terminal is no way around that. In auto it decides itself, and in
/// bypass it never asks. mode is what Claude says it is in, and until it says so its command tells.
fn asks_for_commands(command: &str, mode: Option<&str>) -> bool {
    let w: Vec<&str> = command.split(|c: char| c.is_whitespace() || c == '=').collect();
    let mode = mode.or_else(|| w.iter().position(|x| *x == "--permission-mode").and_then(|i| w.get(i + 1)).copied());
    match mode { Some(m) => !matches!(m.trim_matches(['"', '\'']), "auto" | "bypassPermissions"), None => !super::launch::skips_permissions(command) }
}

impl Keeper {
    /// The browser's requests. None for anything else.
    pub(super) fn browser_act(&mut self, peer: u64, what: &str, m: &Value) -> Option<Answer> {
        let text = |k: &str| m[k].as_str().unwrap_or("").to_owned();
        let (from, key) = (text("from"), text("key"));
        Some(match what {
            "browser-host" => { self.browser.host(&text("pipe"), peer); Ok(Value::Null) }
            "browser-panel" => Ok(self.browser.panel.as_ref().map_or(Value::Null, |p| json!({ "pipe": p.pipe, "window": p.window }))),
            "browser-panel-want" => {
                if self.browser.key_for(&from) != key || key.is_empty() { return Some(refuse("Only a chat that shellBay runs can use its browser")) }
                self.change(&from, false, |s| s.browser_want = true);
                Ok(Value::Null)
            }
            "browser-check" => {
                let Some(s) = self.session(&from) else { return Some(refuse("Only a chat that shellBay runs can use its browser")) };
                let (command, folder) = (s.command.clone(), s.cwd.clone());
                let frees = edits_without_asking(&command, self.engine_mode(&from).as_deref());
                match self.browser.check(now(), on(&self.home), &from, &key, &text("cmd"), m["password"] == true, frees) {
                    Err(e) => refuse(&e),
                    Ok(Check::Go(p)) => { self.change(&from, false, |s| s.browsing = true); Ok(go_answer(&p, &from, &folder)) }
                    Ok(Check::Ask(id)) => {
                        let card = BrowserAsk { id: id.clone(), text: crate::base::text::clean_line(&text("summary"), 200) };
                        self.change(&from, true, |s| { s.browsing = true; s.browser_ask = Some(card) });
                        Ok(json!({ "ask": id }))
                    }
                }
            }
            // something a tool does only when the person allows it, unless they let this chat do anything
            "tool-ask" => {
                let Some(s) = self.session(&from) else { return Some(refuse("Only a chat that shellBay runs can use these tools")) };
                let (command, agent) = (s.command.clone(), s.agent);
                // a command for a terminal: only a Claude chat that asks before it runs one. Codex asks by itself
                if m["runs"] == true && (agent != Agent::Claude || !asks_for_commands(&command, self.engine_mode(&from).as_deref())) { return Some(Ok(json!({ "free": true }))) }
                // the card shows all of what would run, or it does not run: a line that is cut, or has marks that are not shown, could hide some
                let whole = text("summary");
                if m["runs"] == true && (whole.chars().count() > MOST_ASKED || whole.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))) { return Some(refuse("That can't be shown whole to the person. Put it in a script in the project and run that")) }
                match self.browser.ask_about(now(), &from, &key) {
                    Err(e) => refuse(&e),
                    Ok(id) if m["runs"] != true && runs_without_asking(&command, self.engine_mode(&from).as_deref()) => { self.browser.allow(&id, true); Ok(json!({ "ask": id })) }
                    Ok(id) => {
                        let card = BrowserAsk { id: id.clone(), text: crate::base::text::clean_line(&text("summary"), MOST_ASKED) };
                        self.change(&from, true, |s| s.browser_ask = Some(card));
                        Ok(json!({ "ask": id }))
                    }
                }
            }
            "browser-asked" => {
                for chat in self.browser.expired(now()) { self.change(&chat, true, |s| s.browser_ask = None) }
                match self.browser.asked(now(), &from, &key, &text("ask")) {
                    Err(e) => refuse(&e),
                    Ok(said) => {
                        if said != "waiting" { let ask = text("ask"); self.change(&from, true, |s| if s.browser_ask.as_ref().is_some_and(|a| a.id == ask) { s.browser_ask = None }) }
                        Ok(json!(said))
                    }
                }
            }
            "browser-allow" => {
                let ask = text("ask");
                match self.browser.allow(&ask, m["allow"] == true) {
                    Some(chat) => { self.change(&chat, true, |s| if s.browser_ask.as_ref().is_some_and(|a| a.id == ask) { s.browser_ask = None }); Ok(Value::Null) }
                    None => refuse("That ask is not waiting anymore"),
                }
            }
            "browser-focus" => { self.browser_tell(json!({ "cmd": "focus", "chat": text("chat") })); Ok(Value::Null) }
            _ => return None,
        })
    }

    /// Sends a command to the window holding the browser, through its connection to the keeper. Nothing waits for the answer.
    fn browser_tell(&self, mut cmd: Value) {
        let Some(peer) = self.browser.panel.as_ref().and_then(|p| self.browser.hosts.get(&p.pipe)) else { return };
        cmd["t"] = json!("browser-cmd");
        if let Some((p, _)) = self.peers.get(peer) { p.send(&cmd) }
    }

    /// A chat's turn ended: it stops using the browser, what waited for Matt counts as not allowed, and a tab the person stopped it using is free again.
    pub(super) fn browser_turn_end(&mut self, id: &str) {
        self.browser.turn_end(id);
        if self.session(id).is_some_and(|s| s.browsing || s.browser_ask.is_some() || s.browser_want) {
            self.change(id, true, |s| { s.browsing = false; s.browser_ask = None; s.browser_want = false });
            self.browser_tell(json!({ "cmd": "release", "chat": id }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const OFF: bool = false;

    fn tied() -> State { let mut b = State::default(); b.host("browser-9", 1); b }

    #[test]
    fn a_wrong_key_is_refused() {
        let mut b = tied();
        let _ = b.key_for("a");
        assert!(b.check(0, true, "a", "nope", "read", false, true).is_err());
        let k = b.key_for("b");
        assert!(b.check(0, true, "a", &k, "read", false, true).is_err(), "another chat's key");
    }

    #[test]
    fn a_terminal_is_no_way_around_a_chat_that_asks() {
        for m in ["manual", "default", "acceptEdits", "plan", "dontAsk"] { assert!(asks_for_commands("claude --dangerously-skip-permissions", Some(m)), "{m}: what it is in now counts, not how it started") }
        for m in ["auto", "bypassPermissions"] { assert!(!asks_for_commands("claude", Some(m)), "{m}") }
        for c in ["claude", "claude --permission-mode plan", "claude --permission-mode=acceptEdits"] { assert!(asks_for_commands(c, None), "{c}") }
        for c in ["claude --dangerously-skip-permissions", "claude --permission-mode auto", "claude --permission-mode=bypassPermissions"] { assert!(!asks_for_commands(c, None), "{c}") }
    }

    #[test]
    fn clicks_ask_unless_the_chat_edits_freely() {
        let mut b = tied();
        let k = b.key_for("a");
        assert!(matches!(b.check(0, true, "a", &k, "click", false, false).unwrap(), Check::Ask(_)));
        assert_eq!(b.check(0, true, "a", &k, "click", false, true).unwrap(), Check::Go(Panel { pipe: "browser-9".into(), window: 0 }));
        assert!(matches!(b.check(0, true, "a", &k, "read", false, false).unwrap(), Check::Go(_)), "reading never asks");
        assert!(edits_without_asking("claude --permission-mode acceptEdits", None));
        assert!(!edits_without_asking("claude", Some("manual")));
        assert!(edits_without_asking("codex", Some(":workspace")));
        assert!(!edits_without_asking("claude", Some("dontAsk")), "it refuses what wasn't allowed ahead, so it asks here");
    }

    #[test]
    fn typing_a_password_always_asks() {
        let mut b = tied();
        let k = b.key_for("a");
        assert!(matches!(b.check(0, true, "a", &k, "type", true, true).unwrap(), Check::Ask(_)));
    }

    #[test]
    fn an_unanswered_ask_ends() {
        let mut b = tied();
        let k = b.key_for("a");
        let Check::Ask(id) = b.check(0, true, "a", &k, "click", false, false).unwrap() else { panic!() };
        assert_eq!(b.asked(1000, "a", &k, &id).unwrap(), "waiting");
        assert_eq!(b.asked(ASK_WAIT + 1, "a", &k, &id).unwrap(), "deny");
        assert!(b.asked(ASK_WAIT + 2, "a", &k, &id).is_err(), "it is gone");
        let Check::Ask(id) = b.check(0, true, "a", &k, "click", false, false).unwrap() else { panic!() };
        assert_eq!(b.allow(&id, true).as_deref(), Some("a"));
        assert_eq!(b.asked(1, "a", &k, &id).unwrap(), "allow");
    }

    #[test]
    fn the_window_is_the_browser_once_it_says_so() {
        let mut b = State::default();
        assert_eq!(b.panel, None);
        b.host("browser-9", 1);
        assert_eq!(b.panel, Some(Panel { pipe: "browser-9".into(), window: 0 }));
        b.host_left(1);
        assert_eq!(b.panel, None);
        let k = b.key_for("a");
        assert_eq!(b.check(0, true, "a", &k, "open", false, true).unwrap_err(), CLOSED);
    }

    #[test]
    fn a_check_gives_the_chats_folder() {
        let a = go_answer(&Panel { pipe: "browser-9".into(), window: 0 }, "a", r"C:\work");
        assert_eq!((a["pipe"].as_str(), a["folder"].as_str(), a["chat"].as_str()), (Some("browser-9"), Some(r"C:\work"), Some("a")));
    }

    #[test]
    fn the_browser_is_on_unless_turned_off() {
        let home = std::env::temp_dir().join(format!("shellbay-on-{}", fresh()));
        std::fs::create_dir_all(&home).unwrap();
        assert!(on(&home));
        std::fs::write(home.join("browser-off"), "").unwrap();
        assert!(!on(&home));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn turn_end_stops_browsing() {
        let mut b = tied();
        let k = b.key_for("a");
        let Check::Ask(id) = b.check(0, true, "a", &k, "click", false, false).unwrap() else { panic!() };
        b.turn_end("a");
        assert_eq!(b.asked(1, "a", &k, &id).unwrap(), "deny");
    }

    #[test]
    fn off_means_refused() {
        let mut b = tied();
        let k = b.key_for("a");
        assert_eq!(b.check(0, OFF, "a", &k, "read", false, true).unwrap_err(), "The Browser tab is off in shellBay's settings.");
    }

    #[test]
    fn the_window_says_again_after_the_keeper_restarts() {
        // a new keeper knows nothing until the window's helper connects and says it is the browser
        let mut b = State::default();
        b.host("browser-9", 4);
        b.host("browser-9", 5);
        assert_eq!(b.panel, Some(Panel { pipe: "browser-9".into(), window: 0 }));
        b.host_left(4);
        assert!(b.panel.is_some(), "the old connection leaving doesn't drop the new one");
    }
}
