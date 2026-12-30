//! Codex as an engine: its app server, JSON-RPC over stdin and stdout.
use super::{Allow, Ask, Choice, Event};
use serde_json::{Value, json};
use std::collections::HashMap;

/// What a request of ours was, to read its answer.
enum Sent { Init, Models, Profiles, Thread, Start, Steer(String), Interrupt, Other }

pub struct Codex {
    n: u64, sent: HashMap<u64, Sent>, cwd: String, chat: Option<String>,
    thread: Option<String>, turn: Option<String>,
    /// Open asks, by the id Codex gave its request, and whether it asked the older way.
    asks: HashMap<String, (Value, bool)>,
    model: String, effort: String, mode: String,
    models: Vec<Choice>, modes: Vec<String>,
    /// The permission mode the person's command starts with, and whether turns must carry the mode (the person chose it, or Codex has another).
    start_mode: Option<String>, chosen: bool,
    /// Messages a steer missed its turn with, for the next turn.
    waiting: Vec<String>,
    failed_open: bool,
    /// Whether this turn has written anything yet, so a new message starts a new paragraph.
    wrote: bool,
}

fn s(v: &Value) -> String { v.as_str().unwrap_or("").to_owned() }
/// The permission profile a sandbox is, by Codex's own names.
fn profile_of(sandbox: &Value) -> String { match sandbox["type"].as_str() { Some("readOnly") => ":read-only", Some("workspaceWrite") => ":workspace", Some("dangerFullAccess") => ":danger-full-access", _ => "" }.into() }
/// What a turn needs for a permission profile.
fn settings_of(profile: &str) -> Option<(Value, &'static str)> {
    match profile {
        ":read-only" => Some((json!({ "type": "readOnly", "networkAccess": false }), "on-request")),
        ":workspace" => Some((json!({ "type": "workspaceWrite", "writableRoots": [], "networkAccess": false, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false }), "on-request")),
        ":danger-full-access" => Some((json!({ "type": "dangerFullAccess" }), "never")),
        _ => None,
    }
}
/// A command as the person would type it, without the shell Codex runs it in.
fn command_of(item: &Value) -> String { item["commandActions"][0]["command"].as_str().map_or_else(|| s(&item["command"]), str::to_owned) }

impl Codex {
    pub fn new(cwd: String, chat: Option<String>, model: Option<String>) -> Codex {
        Codex { n: 0, sent: HashMap::new(), cwd, chat, thread: None, turn: None, asks: HashMap::new(), model: model.unwrap_or_default(), effort: String::new(), mode: String::new(), models: vec![], modes: vec![], start_mode: None, chosen: false, waiting: vec![], failed_open: false, wrote: false }
    }
    /// The permission mode the person's command asks for, such as ":danger-full-access" for --yolo. It wins over what Codex reports.
    pub fn with_mode(mut self, mode: Option<String>) -> Self { self.start_mode = mode; self }
    /// The chat's thread, once Codex has started or found it.
    pub fn thread(&self) -> Option<&str> { self.thread.as_deref() }
    /// Codex could not start or find the chat's thread, so nothing can be said to it.
    pub fn failed_to_open(&self) -> bool { self.failed_open }
    fn request(&mut self, what: Sent, method: &str, params: Value) -> String {
        self.n += 1;
        self.sent.insert(self.n, what);
        json!({ "jsonrpc": "2.0", "id": self.n, "method": method, "params": params }).to_string()
    }
    fn now(&self) -> Event { Event::Now { model: self.model.clone(), effort: self.effort.clone(), mode: self.mode.clone() } }
    pub fn opening(&mut self) -> Vec<String> {
        vec![self.request(Sent::Init, "initialize", json!({ "clientInfo": { "name": "shellbay", "title": "shellBay", "version": env!("CARGO_PKG_VERSION") }, "capabilities": null }))]
    }
    fn text_input(text: &str) -> Value { json!([{ "type": "text", "text": text, "text_elements": [] }]) }
    fn start(&mut self, thread: String, text: &str) -> String {
        let mut params = json!({ "threadId": thread, "input": Self::text_input(text) });
        if !self.model.is_empty() { params["model"] = self.model.clone().into() }
        if !self.effort.is_empty() { params["effort"] = self.effort.clone().into() }
        // Codex keeps its own sandbox, from the person's settings, unless the mode was chosen here
        if self.chosen && let Some((sandbox, approval)) = settings_of(&self.mode) { params["sandboxPolicy"] = sandbox; params["approvalPolicy"] = approval.into() }
        self.request(Sent::Start, "turn/start", params)
    }

    pub fn heard(&mut self, line: &str) -> (Vec<Event>, Vec<String>) {
        let Ok(m) = serde_json::from_str::<Value>(line) else { return (vec![], vec![]) };
        let (mut out, mut lines) = (vec![], vec![]);
        // an answer to one of ours
        if m.get("method").is_none() && let Some(id) = m["id"].as_u64() {
            let r = &m["result"];
            let failed = m["error"].is_object().then(|| m["error"]["message"].as_str().unwrap_or("an error").to_owned());
            match self.sent.remove(&id).unwrap_or(Sent::Other) {
                Sent::Init => {
                    lines.push(json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }).to_string());
                    lines.push(self.request(Sent::Models, "model/list", json!({})));
                    lines.push(self.request(Sent::Profiles, "permissionProfile/list", json!({})));
                    let model = (!self.model.is_empty()).then(|| self.model.clone());
                    lines.push(match self.chat.clone() {
                        Some(id) => self.request(Sent::Thread, "thread/resume", json!({ "threadId": id, "cwd": self.cwd, "model": model })),
                        None => self.request(Sent::Thread, "thread/start", json!({ "cwd": self.cwd, "model": model })),
                    });
                }
                Sent::Models => {
                    self.models = r["data"].as_array().into_iter().flatten().filter(|x| x["hidden"] != true).map(|x| Choice { id: s(&x["model"]), name: s(&x["displayName"]), efforts: x["supportedReasoningEfforts"].as_array().into_iter().flatten().map(|e| s(&e["reasoningEffort"])).collect(), resolved: s(&x["model"]), about: s(&x["description"]) }).collect();
                    // its models can come after its modes: what it offers shows again with them
                    if !self.modes.is_empty() { out.push(Event::Choices { models: self.models.clone(), modes: self.modes.clone(), commands: vec![] }) }
                }
                Sent::Profiles => {
                    self.modes = r["data"].as_array().into_iter().flatten().filter(|x| x["allowed"] != false).map(|x| s(&x["id"])).collect();
                    out.push(Event::Choices { models: self.models.clone(), modes: self.modes.clone(), commands: vec![] });
                }
                Sent::Thread => match failed {
                    Some(e) => { self.failed_open = true; out.push(Event::TurnEnd { failed: Some(format!("Codex could not open this chat: {e}")) }) }
                    None => {
                        self.thread = r["thread"]["id"].as_str().map(str::to_owned);
                        (self.model, self.effort, self.mode) = (s(&r["model"]), s(&r["reasoningEffort"]), profile_of(&r["sandbox"]));
                        if let Some(m) = self.start_mode.clone().filter(|m| *m != self.mode && settings_of(m).is_some()) { self.mode = m; self.chosen = true }
                        out.push(self.now());
                    }
                },
                Sent::Start => if let Some(e) = failed { out.push(Event::TurnEnd { failed: Some(e) }) },
                // a steer misses when its turn has just ended: the message starts the next turn, now or once the running one ends
                Sent::Steer(text) => if failed.is_some() {
                    match (self.turn.is_none(), self.thread.clone()) {
                        (true, Some(thread)) => lines.push(self.start(thread, &text)),
                        _ => self.waiting.push(text),
                    }
                },
                Sent::Interrupt | Sent::Other => {}
            }
            return (out, lines);
        }
        let p = &m["params"];
        match m["method"].as_str().unwrap_or("") {
            // it asks: the id is its own, and the answer goes back under it
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" | "execCommandApproval" | "applyPatchApproval" => {
                let ask = m["id"].to_string();
                let method = m["method"].as_str().unwrap_or("");
                let older = matches!(method, "execCommandApproval" | "applyPatchApproval");
                self.asks.insert(ask.clone(), (m["id"].clone(), older));
                let command = matches!(method, "item/commandExecution/requestApproval" | "execCommandApproval");
                let about = match method {
                    "item/commandExecution/requestApproval" => command_of(p),
                    "execCommandApproval" => p["parsedCmd"][0]["cmd"].as_str().map_or_else(|| p["command"].as_array().into_iter().flatten().map(s).collect::<Vec<_>>().join(" "), str::to_owned),
                    _ => p["reason"].as_str().map(str::to_owned).or_else(|| p["fileChanges"].as_object().filter(|f| !f.is_empty()).map(|f| f.keys().cloned().collect::<Vec<_>>().join(", "))).unwrap_or_else(|| "a file".into()),
                };
                out.push(Event::Ask { ask, tool: if command { "Bash" } else { "Edit" }.into(), about, input: p.clone(), always: true });
            }
            "turn/started" => { self.turn = p["turn"]["id"].as_str().map(str::to_owned); self.wrote = false; out.push(Event::Turn) }
            "turn/completed" => {
                self.turn = None;
                let t = &p["turn"];
                out.push(Event::TurnEnd { failed: (t["status"] == "failed").then(|| t["error"]["message"].as_str().unwrap_or("It stopped with an error").to_owned()) });
                if !self.waiting.is_empty() && let Some(thread) = self.thread.clone() {
                    let text = std::mem::take(&mut self.waiting).join("\n\n");
                    lines.push(self.start(thread, &text));
                }
            }
            "item/started" if p["item"]["type"] == "agentMessage" && self.wrote => out.push(Event::Text { d: "\n\n".into() }),
            "item/agentMessage/delta" => { self.wrote = true; out.push(Event::Text { d: s(&p["delta"]) }) }
            "item/started" if p["item"]["type"] == "commandExecution" => out.push(Event::Step { n: s(&p["item"]["id"]), tool: "Bash".into(), about: command_of(&p["item"]) }),
            "item/completed" => {
                let i = &p["item"];
                match i["type"].as_str() {
                    Some("commandExecution") => out.push(Event::StepEnd { n: s(&i["id"]), out: s(&i["aggregatedOutput"]).trim_end().to_owned(), failed: i["exitCode"].as_i64().is_some_and(|c| c != 0) || i["status"] == "failed" }),
                    Some("fileChange") => for c in i["changes"].as_array().into_iter().flatten() { out.push(Event::File { path: s(&c["path"]), diff: s(&c["diff"]) }) },
                    _ => {}
                }
            }
            "turn/plan/updated" => out.push(Event::Plan { items: p["plan"].clone() }),
            "account/rateLimits/updated" => out.push(Event::Limits { v: p["rateLimits"].clone() }),
            "serverRequest/resolved" => if let Some(id) = p.get("requestId") { let ask = id.to_string(); if self.asks.remove(&ask).is_some() { out.push(Event::Asked { ask }) } },
            // any other request of Codex's is answered, or its turn waits for good
            method if !m["id"].is_null() => lines.push(json!({ "jsonrpc": "2.0", "id": m["id"], "error": { "code": -32601, "message": format!("shellBay does not support {method} yet") } }).to_string()),
            _ => {}
        }
        (out, lines)
    }

    pub fn ask(&mut self, a: Ask) -> (Vec<Event>, Vec<String>) {
        let Some(thread) = self.thread.clone() else { return (vec![], vec![]) };
        match a {
            Ask::Say(text) => match self.turn.clone() {
                Some(turn) => (vec![], vec![self.request(Sent::Steer(text.clone()), "turn/steer", json!({ "threadId": thread, "input": Self::text_input(&text), "expectedTurnId": turn }))]),
                None => (vec![], vec![self.start(thread, &text)]),
            },
            Ask::Answer { ask, allow } => {
                let Some((id, older)) = self.asks.remove(&ask) else { return (vec![], vec![]) };
                let decision = match (older, allow) {
                    (false, Allow::Once) => json!("accept"), (false, Allow::Always) => json!("acceptForSession"), (false, Allow::Deny) => json!("decline"),
                    (true, Allow::Once) => json!("approved"), (true, Allow::Always) => json!("approved_for_session"), (true, Allow::Deny) => json!({ "denied": { "rejection": "Denied in shellBay" } }),
                };
                (vec![Event::Asked { ask }], vec![json!({ "jsonrpc": "2.0", "id": id, "result": { "decision": decision } }).to_string()])
            }
            // Codex asks no questions of this kind
            Ask::Choose { .. } => (vec![], vec![]),
            // a new model, effort or permission goes with the next turn it starts
            Ask::Set { model, effort, mode } => {
                if let Some(m) = model { self.model = m }
                if let Some(e) = effort { self.effort = e }
                if let Some(m) = mode { self.mode = m; self.chosen = true }
                (vec![self.now()], vec![])
            }
            Ask::Stop => match self.turn.clone() { Some(turn) => (vec![], vec![self.request(Sent::Interrupt, "turn/interrupt", json!({ "threadId": thread, "turnId": turn }))]), None => (vec![], vec![]) },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIXTURE: &str = include_str!("fixtures/codex.jsonl");
    fn method(line: &str) -> String { s(&serde_json::from_str::<Value>(line).unwrap()["method"]) }
    fn opened() -> (Codex, Vec<String>) {
        let mut c = Codex::new(r"C:\w".into(), None, None);
        assert_eq!(method(&c.opening()[0]), "initialize");
        let (_, lines) = c.heard(r#"{"jsonrpc":"2.0","id":1,"result":{"userAgent":"codex"}}"#);
        (c, lines)
    }
    #[test]
    fn what_it_writes_in_parts_stays_in_paragraphs() {
        let (mut c, _) = opened();
        let note = |m: &str, p: Value| json!({ "jsonrpc": "2.0", "method": m, "params": p }).to_string();
        let mut text = String::new();
        for (m, p) in [
            ("turn/started", json!({ "threadId": "t", "turn": { "id": "turn-1" } })),
            ("item/started", json!({ "item": { "type": "agentMessage", "id": "a" } })),
            ("item/agentMessage/delta", json!({ "itemId": "a", "delta": "I'll look." })),
            ("item/started", json!({ "item": { "type": "agentMessage", "id": "b" } })),
            ("item/agentMessage/delta", json!({ "itemId": "b", "delta": "Done." })),
        ] { for e in c.heard(&note(m, p)).0 { if let Event::Text { d } = e { text += &d } } }
        assert_eq!(text, "I'll look.\n\nDone.");
    }
    #[test]
    fn codex_opens_its_thread_after_the_handshake() {
        let (_, lines) = opened();
        assert_eq!(lines.iter().map(|l| method(l)).collect::<Vec<_>>(), ["initialized", "model/list", "permissionProfile/list", "thread/start"]);
        assert!(lines[3].contains(r#""cwd":"C:\\w""#));
        let mut old = Codex::new(r"C:\w".into(), Some("01a2".into()), Some("gpt-6.3-astra".into()));
        old.opening();
        let l = old.heard(r#"{"jsonrpc":"2.0","id":1,"result":{}}"#).1;
        assert_eq!(method(&l[3]), "thread/resume");
        assert!(l[3].contains(r#""cwd":"C:\\w""#));
        assert!(l[3].contains(r#""threadId":"01a2""#) && l[3].contains("gpt-6.3-astra"));
    }
    #[test]
    fn codexs_lines_become_events() {
        let (mut c, _) = opened();
        let e: Vec<Event> = FIXTURE.lines().flat_map(|l| c.heard(l).0).collect();
        let Event::Choices { models, modes, .. } = &e[0] else { panic!("{e:?}") };
        assert_eq!(models.len(), 1, "a hidden model is not offered");
        assert_eq!(models[0].efforts, ["low", "medium", "ultra"]);
        assert_eq!(modes, &[":read-only", ":workspace", ":danger-full-access"]);
        assert_eq!(e[1], Event::Now { model: "gpt-6.3-astra".into(), effort: "medium".into(), mode: ":workspace".into() });
        assert_eq!(c.thread(), Some("01a29e12-2853-7332-a3e9-ca59478a6ca3"));
        assert_eq!(e[2], Event::Turn);
        assert_eq!(e[3], Event::Text { d: "Checking git.".into() });
        assert_eq!(e[4], Event::Step { n: "exec-1".into(), tool: "Bash".into(), about: "git --version".into() });
        assert!(matches!(&e[5], Event::Ask { ask, tool, about, always: true, .. } if ask == "0" && tool == "Bash" && about == "git --version"));
        assert_eq!(e[6], Event::StepEnd { n: "exec-1".into(), out: "git version 2.45.1".into(), failed: false });
        assert_eq!(e[7], Event::File { path: r"C:\w\hello.txt".into(), diff: "+hi\n".into() });
        assert!(matches!(e[8], Event::Limits { .. }));
        assert_eq!(e[9], Event::TurnEnd { failed: None });
    }
    #[test]
    fn a_message_during_a_turn_steers_it() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(4) { c.heard(l); }
        let steer = c.ask(Ask::Say("and this".into())).1;
        assert_eq!(method(&steer[0]), "turn/steer");
        assert!(steer[0].contains(r#""expectedTurnId":"turn-1""#));
        for l in FIXTURE.lines().skip(4) { c.heard(l); }
        assert_eq!(method(&c.ask(Ask::Say("next".into())).1[0]), "turn/start");
    }
    #[test]
    fn a_new_model_goes_with_the_next_turn() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(3) { c.heard(l); }
        let (now, lines) = c.ask(Ask::Set { model: Some("gpt-6.2-astra".into()), effort: Some("low".into()), mode: Some(":read-only".into()) });
        assert!(lines.is_empty() && matches!(&now[0], Event::Now { model, .. } if model == "gpt-6.2-astra"));
        let start: Value = serde_json::from_str(&c.ask(Ask::Say("go".into())).1[0]).unwrap();
        assert_eq!((start["params"]["model"].as_str(), start["params"]["effort"].as_str(), start["params"]["approvalPolicy"].as_str()), (Some("gpt-6.2-astra"), Some("low"), Some("on-request")));
        assert_eq!(start["params"]["sandboxPolicy"]["type"], "readOnly");
    }
    #[test]
    fn answering_replies_under_codexs_own_id() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(7) { c.heard(l); }
        let (e, lines) = c.ask(Ask::Answer { ask: "0".into(), allow: Allow::Always });
        assert_eq!(serde_json::from_str::<Value>(&lines[0]).unwrap(), json!({ "jsonrpc": "2.0", "id": 0, "result": { "decision": "acceptForSession" } }));
        assert_eq!(e, [Event::Asked { ask: "0".into() }]);
    }
    fn id_of(line: &str) -> Value { serde_json::from_str::<Value>(line).unwrap()["id"].clone() }
    fn error(id: &Value, message: &str) -> String { json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32600, "message": message } }).to_string() }
    const TURN_DONE: &str = r#"{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"t","turn":{"id":"turn-1","status":"completed","error":null,"items":[]}}}"#;
    const TURN_2: &str = r#"{"jsonrpc":"2.0","method":"turn/started","params":{"threadId":"t","turn":{"id":"turn-2","status":"inProgress","items":[]}}}"#;
    #[test]
    fn a_steer_that_misses_its_turn_starts_a_new_one() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(4) { c.heard(l); }
        let steer = c.ask(Ask::Say("and this".into())).1.remove(0);
        c.heard(TURN_DONE);
        let (e, lines) = c.heard(&error(&id_of(&steer), "expected turn turn-1"));
        assert!(e.is_empty(), "the turn is not ended again: {e:?}");
        assert_eq!(method(&lines[0]), "turn/start");
        assert!(lines[0].contains(r#""text":"and this""#));
    }
    #[test]
    fn a_steer_that_misses_while_another_turn_runs_waits_for_its_end() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(4) { c.heard(l); }
        let steer = c.ask(Ask::Say("and this".into())).1.remove(0);
        c.heard(TURN_DONE);
        c.heard(TURN_2);
        assert_eq!(c.heard(&error(&id_of(&steer), "expected turn turn-1")), (vec![], vec![]));
        let (e, lines) = c.heard(TURN_DONE);
        assert_eq!(e, [Event::TurnEnd { failed: None }]);
        assert_eq!(method(&lines[0]), "turn/start", "the message is not lost");
        assert!(lines[0].contains(r#""text":"and this""#));
    }
    #[test]
    fn a_failed_stop_is_ignored_and_a_failed_start_ends_the_turn() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(4) { c.heard(l); }
        let stop = c.ask(Ask::Stop).1.remove(0);
        assert_eq!(c.heard(&error(&id_of(&stop), "no turn")), (vec![], vec![]));
        c.heard(TURN_DONE);
        let start = c.ask(Ask::Say("go".into())).1.remove(0);
        assert_eq!(c.heard(&error(&id_of(&start), "busy")).0, [Event::TurnEnd { failed: Some("busy".into()) }]);
    }
    #[test]
    fn a_chat_that_cannot_open_says_so() {
        let (mut c, lines) = opened();
        assert!(!c.failed_to_open());
        let (e, _) = c.heard(&error(&id_of(&lines[3]), "no such thread"));
        assert_eq!(e, [Event::TurnEnd { failed: Some("Codex could not open this chat: no such thread".into()) }]);
        assert!(c.failed_to_open() && c.thread().is_none());
    }
    #[test]
    fn unknown_server_requests_are_refused() {
        let (mut c, _) = opened();
        for id in [json!(5), json!("x-1")] {
            let (e, lines) = c.heard(&json!({ "jsonrpc": "2.0", "id": id, "method": "item/tool/requestUserInput", "params": {} }).to_string());
            assert!(e.is_empty());
            assert_eq!(serde_json::from_str::<Value>(&lines[0]).unwrap(), json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "shellBay does not support item/tool/requestUserInput yet" } }));
        }
    }
    #[test]
    fn older_approvals_are_asks_too() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(3) { c.heard(l); }
        let (e, _) = c.heard(&json!({ "jsonrpc": "2.0", "id": 7, "method": "execCommandApproval", "params": { "conversationId": "t", "callId": "c1", "approvalId": null, "command": ["pwsh", "-c", "git status"], "cwd": "C:\\w", "reason": null, "parsedCmd": [{ "type": "unknown", "cmd": "git status" }] } }).to_string());
        assert!(matches!(&e[0], Event::Ask { ask, tool, about, .. } if ask == "7" && tool == "Bash" && about == "git status"), "{e:?}");
        let (e, _) = c.heard(&json!({ "jsonrpc": "2.0", "id": 8, "method": "applyPatchApproval", "params": { "conversationId": "t", "callId": "c2", "fileChanges": { "C:\\w\\a.txt": { "type": "add", "content": "hi" } }, "reason": null, "grantRoot": null } }).to_string());
        assert!(matches!(&e[0], Event::Ask { ask, tool, about, .. } if ask == "8" && tool == "Edit" && about == r"C:\w\a.txt"), "{e:?}");
        let answer = |c: &mut Codex, ask: &str, allow| serde_json::from_str::<Value>(&c.ask(Ask::Answer { ask: ask.into(), allow }).1[0]).unwrap()["result"]["decision"].clone();
        assert_eq!(answer(&mut c, "7", Allow::Always), json!("approved_for_session"));
        assert_eq!(answer(&mut c, "8", Allow::Deny), json!({ "denied": { "rejection": "Denied in shellBay" } }));
        c.heard(&json!({ "jsonrpc": "2.0", "id": 9, "method": "execCommandApproval", "params": { "command": ["git", "log"], "parsedCmd": [] } }).to_string());
        assert_eq!(answer(&mut c, "9", Allow::Once), json!("approved"));
    }
    #[test]
    fn codex_keeps_its_own_sandbox_until_the_mode_is_changed() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(3) { c.heard(l); }
        let start: Value = serde_json::from_str(&c.ask(Ask::Say("go".into())).1[0]).unwrap();
        assert!(start["params"].get("sandboxPolicy").is_none() && start["params"].get("approvalPolicy").is_none(), "{start}");
        c.ask(Ask::Set { model: None, effort: None, mode: Some(":workspace".into()) });
        let start: Value = serde_json::from_str(&c.ask(Ask::Say("go".into())).1[0]).unwrap();
        assert_eq!(start["params"]["sandboxPolicy"]["type"], "workspaceWrite", "once the person picks one, it is sent");
    }
    #[test]
    fn a_start_mode_wins_over_what_codex_reports() {
        let mut c = Codex::new(r"C:\w".into(), None, None).with_mode(Some(":danger-full-access".into()));
        c.opening();
        c.heard(r#"{"jsonrpc":"2.0","id":1,"result":{}}"#);
        let e: Vec<Event> = FIXTURE.lines().take(3).flat_map(|l| c.heard(l).0).collect();
        assert!(matches!(e.last(), Some(Event::Now { mode, .. }) if mode == ":danger-full-access"), "{e:?}");
        let start: Value = serde_json::from_str(&c.ask(Ask::Say("go".into())).1[0]).unwrap();
        assert_eq!((start["params"]["sandboxPolicy"]["type"].as_str(), start["params"]["approvalPolicy"].as_str()), (Some("dangerFullAccess"), Some("never")));
        let mut same = Codex::new(r"C:\w".into(), None, None).with_mode(Some(":workspace".into()));
        same.opening();
        same.heard(r#"{"jsonrpc":"2.0","id":1,"result":{}}"#);
        for l in FIXTURE.lines().take(3) { same.heard(l); }
        let start: Value = serde_json::from_str(&same.ask(Ask::Say("go".into())).1[0]).unwrap();
        assert!(start["params"].get("sandboxPolicy").is_none(), "a start mode Codex already has is not forced");
    }
    #[test]
    fn its_models_show_even_when_they_come_after_its_modes() {
        let (mut c, _) = opened();
        let mut l = FIXTURE.lines();
        let (models, profiles) = (l.next().unwrap(), l.next().unwrap());
        c.heard(profiles);
        let e = c.heard(models).0;
        assert!(matches!(e.last(), Some(Event::Choices { models, modes, .. }) if !models.is_empty() && !modes.is_empty()), "{e:?}");
    }
}
