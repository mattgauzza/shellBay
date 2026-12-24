//! What the keeper knows about the browser in the side panel: Chrome's helpers, which window is the panel's, each chat's key, and what waits for Matt to allow.
//! It only keeps track; the tools talk to the helper's own pipe, so the keeper never waits on Chrome.
use super::{Answer, Keeper, refuse};
use crate::base::{now, types::BrowserAsk};
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path};

/// The Browser tab setting: on when this file is in shellBay's home.
pub fn on(home: &Path) -> bool { home.join("browser-on").exists() }

/// How long an ask waits for Matt before it counts as not allowed.
pub const ASK_WAIT: i64 = 5 * 60 * 1000;

/// The Chrome window in the side panel, and the helper that reaches it.
#[derive(Clone, Debug, PartialEq)]
pub struct Panel { pub pipe: String, pub window: u64 }

/// What a chat may do now.
#[derive(Debug, PartialEq)]
pub enum Check { Go(Panel), Ask(String) }

struct Ask { chat: String, at: i64, allowed: Option<bool> }

#[derive(Default)]
pub struct State {
    /// Each helper's pipe, with the keeper connection it came on, so the keeper can tell it things.
    pub hosts: HashMap<String, u64>,
    pub panel: Option<Panel>,
    token: Option<String>,
    keys: HashMap<String, String>,
    asks: HashMap<String, Ask>,
    /// Tokens helpers reported before the window said it opened them, as after the keeper restarts: the window's own token ties at once.
    seen: HashMap<String, (String, u64)>,
}

fn fresh() -> String { crate::base::text::hex(&crate::base::text::random(16)) }

impl State {
    /// A chat's key, given to its tools so no other program can drive the browser as that chat.
    pub fn key_for(&mut self, chat: &str) -> String { self.keys.entry(chat.to_owned()).or_insert_with(fresh).clone() }
    pub fn host(&mut self, pipe: &str, peer: u64) { self.hosts.insert(pipe.to_owned(), peer); }
    /// A helper's connection ended: its pipe and its panel go.
    pub fn host_left(&mut self, peer: u64) {
        self.hosts.retain(|_, p| *p != peer);
        if self.panel.as_ref().is_some_and(|p| !self.hosts.contains_key(&p.pipe)) { self.panel = None }
    }
    /// The window opens a Chrome window with this token, which the extension reports back from it. A window that had one already, before the keeper restarted, gives it again.
    pub fn panel_open(&mut self, had: Option<&str>) -> String {
        let t = had.filter(|t| !t.is_empty()).map_or_else(fresh, str::to_owned);
        self.token = Some(t.clone());
        if let Some((pipe, window)) = self.seen.remove(&t) { self.tie(&pipe, &t, window); }
        t
    }
    /// The extension saw the token: that window is the panel's. A token not asked for is kept a while, in case the window says it is its own.
    pub fn tie(&mut self, pipe: &str, token: &str, window: u64) -> bool {
        if !self.hosts.contains_key(pipe) { return false }
        if self.token.as_deref() != Some(token) {
            if self.seen.len() >= 8 { self.seen.clear() }
            self.seen.insert(token.to_owned(), (pipe.to_owned(), window));
            return false
        }
        self.panel = Some(Panel { pipe: pipe.to_owned(), window });
        true
    }
    pub fn closed(&mut self, pipe: &str, window: u64) { if self.panel.as_ref().is_some_and(|p| p.pipe == pipe && p.window == window) { self.panel = None } }

    /// Whether chat may do cmd now. password is true when it would type into a password field; frees is true when its setting lets it change things without asking.
    #[allow(clippy::too_many_arguments)]
    pub fn check(&mut self, now: i64, on: bool, chat: &str, key: &str, cmd: &str, password: bool, frees: bool) -> Result<Check, String> {
        if !on { return Err("The Browser tab is off in shellBay's settings.".into()) }
        if key.is_empty() || self.keys.get(chat).map(String::as_str) != Some(key) { return Err("Only a chat that shellBay runs can use its browser.".into()) }
        let panel = self.panel.clone().ok_or("The Browser tab isn't open. Ask the person to open it, or call browser_open.")?;
        if password || (matches!(cmd, "click" | "type") && !frees) {
            let id = fresh();
            self.asks.insert(id.clone(), Ask { chat: chat.to_owned(), at: now, allowed: None });
            return Ok(Check::Ask(id))
        }
        Ok(Check::Go(panel))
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

/// Whether a chat's permission setting lets it change things without asking, so clicks and typing need no ask either.
pub fn edits_without_asking(command: &str, mode: Option<&str>) -> bool {
    let set = mode.map(str::to_owned).or_else(|| { let w: Vec<&str> = command.split_whitespace().collect(); w.iter().position(|x| *x == "--permission-mode").and_then(|i| w.get(i + 1)).map(|m| m.to_string()) });
    super::launch::skips_permissions(command) || set.is_some_and(|m| matches!(m.as_str(), "acceptEdits" | "bypassPermissions" | "auto" | ":workspace" | ":danger-full-access"))
}

impl Keeper {
    /// The browser's requests. None for anything else.
    pub(super) fn browser_act(&mut self, peer: u64, what: &str, m: &Value) -> Option<Answer> {
        let text = |k: &str| m[k].as_str().unwrap_or("").to_owned();
        let (from, key) = (text("from"), text("key"));
        Some(match what {
            "browser-host" => { self.browser.host(&text("pipe"), peer); Ok(Value::Null) }
            "browser-token" => {
                if self.browser.tie(&text("pipe"), &text("token"), m["window"].as_u64().unwrap_or(0)) {
                    let wanting: Vec<String> = self.sessions.iter().filter(|s| s.browser_want).map(|s| s.id.clone()).collect();
                    for id in wanting { self.change(&id, false, |s| s.browser_want = false) }
                }
                Ok(Value::Null)
            }
            "browser-closed" => { self.browser.closed(&text("pipe"), m["window"].as_u64().unwrap_or(0)); Ok(Value::Null) }
            "browser-canceled" => Ok(Value::Null),
            "browser-panel-open" => Ok(json!({ "token": self.browser.panel_open(m["token"].as_str()) })),
            "browser-panel" => Ok(self.browser.panel.as_ref().map_or(Value::Null, |p| json!({ "pipe": p.pipe, "window": p.window }))),
            "browser-panel-want" => {
                if self.browser.key_for(&from) != key || key.is_empty() { return Some(refuse("Only a chat that shellBay runs can use its browser")) }
                self.change(&from, false, |s| s.browser_want = true);
                Ok(Value::Null)
            }
            "browser-check" => {
                let Some(s) = self.session(&from) else { return Some(refuse("Only a chat that shellBay runs can use its browser")) };
                let frees = edits_without_asking(&s.command, self.engine_mode(&from).as_deref());
                match self.browser.check(now(), on(&self.home), &from, &key, &text("cmd"), m["password"] == true, frees) {
                    Err(e) => refuse(&e),
                    Ok(Check::Go(p)) => { self.change(&from, false, |s| s.browsing = true); Ok(json!({ "pipe": p.pipe, "window": p.window, "chat": from })) }
                    Ok(Check::Ask(id)) => {
                        let card = BrowserAsk { id: id.clone(), text: crate::base::text::clean_line(&text("summary"), 200) };
                        self.change(&from, true, |s| { s.browsing = true; s.browser_ask = Some(card) });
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

    /// Sends a command to the helper of the panel's Chrome, through its connection to the keeper. Nothing waits for the answer.
    fn browser_tell(&self, mut cmd: Value) {
        let Some(peer) = self.browser.panel.as_ref().and_then(|p| self.browser.hosts.get(&p.pipe)) else { return };
        cmd["t"] = json!("browser-cmd");
        if let Some((p, _)) = self.peers.get(peer) { p.send(&cmd) }
    }

    /// A chat's turn ended: it stops using the browser, what waited for Matt counts as not allowed, and Chrome's bar for its tab goes.
    pub(super) fn browser_turn_end(&mut self, id: &str) {
        self.browser.turn_end(id);
        if self.session(id).is_some_and(|s| s.browsing || s.browser_ask.is_some()) {
            self.change(id, true, |s| { s.browsing = false; s.browser_ask = None });
            self.browser_tell(json!({ "cmd": "release", "chat": id }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const OFF: bool = false;

    fn tied() -> State { let mut b = State::default(); b.host("browser-9", 1); let t = b.panel_open(None); b.tie("browser-9", &t, 7); b }

    #[test]
    fn a_wrong_key_is_refused() {
        let mut b = tied();
        let _ = b.key_for("a");
        assert!(b.check(0, true, "a", "nope", "read", false, true).is_err());
        let k = b.key_for("b");
        assert!(b.check(0, true, "a", &k, "read", false, true).is_err(), "another chat's key");
    }

    #[test]
    fn clicks_ask_unless_the_chat_edits_freely() {
        let mut b = tied();
        let k = b.key_for("a");
        assert!(matches!(b.check(0, true, "a", &k, "click", false, false).unwrap(), Check::Ask(_)));
        assert_eq!(b.check(0, true, "a", &k, "click", false, true).unwrap(), Check::Go(Panel { pipe: "browser-9".into(), window: 7 }));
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
    fn the_token_ties_the_panel() {
        let mut b = State::default();
        b.host("browser-9", 1);
        let t = b.panel_open(None);
        assert!(!b.tie("browser-9", "not-it", 3));
        assert_eq!(b.panel, None);
        assert!(b.tie("browser-9", &t, 3));
        assert_eq!(b.panel, Some(Panel { pipe: "browser-9".into(), window: 3 }));
        b.closed("browser-9", 3);
        assert_eq!(b.panel, None);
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
    fn the_panel_ties_again_after_the_keeper_restarts() {
        // the helper says its token before the window says it is the panel's
        let mut b = State::default();
        b.host("browser-9", 1);
        assert!(!b.tie("browser-9", "old", 7));
        assert_eq!(b.panel_open(Some("old")), "old");
        assert_eq!(b.panel, Some(Panel { pipe: "browser-9".into(), window: 7 }));
    }
}
