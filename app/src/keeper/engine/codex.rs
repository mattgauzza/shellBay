//! Codex as an engine: its app server, JSON-RPC over stdin and stdout.
use super::{Allow, Ask, Choice, Event};
use serde_json::{Value, json};
use std::collections::HashMap;

/// What a request of ours was, to read its answer.
enum Sent { Init, Models, Profiles, Thread, Start, Steer(String), Interrupt, Other }

/// An ask of Codex's the person has not answered yet: its own id, and what its answer needs.
enum Open {
    /// To run a command or change a file, and whether it asked the older way.
    Do(Value, bool),
    /// To use a tool of an MCP server, and whether it takes "always".
    Tool(Value, bool),
    /// For more than its sandbox allows, with what it asked for.
    More(Value, Value),
    /// Questions it waits on, each with the name its answer goes under.
    Questions(Value, Vec<(String, String)>),
    /// A form of an MCP server: each question, the name of its field, and the field.
    Form(Value, Vec<(String, String, Value)>),
    /// Questions it wrote as a message. It goes on when it is told the answers.
    Written,
}
/// shellBay's own tools that start programs, publish, or act later. Codex's sandbox does not hold them, so they are asked about. The others go ahead, as they do for Claude.
const ASKED_ABOUT: [&str; 6] = ["open_terminal", "type_in_terminal", "restart_terminal", "publish_artifact", "schedule_task", "cancel_scheduled"];

/// The question card's shape, as Claude's questions have it.
fn card(questions: Vec<Value>) -> Value { json!({ "questions": questions }) }
fn options(all: Vec<(String, String)>) -> Value { all.into_iter().map(|(label, description)| json!({ "label": label, "description": description })).collect() }
/// A question for one field of a form, with what can be picked.
fn of_field(name: &str, f: &Value) -> Value {
    let words = |k: &str| f[k].as_str().filter(|t| !t.trim().is_empty()).map(str::to_owned);
    let question = words("description").or_else(|| words("title")).unwrap_or_else(|| name.to_owned());
    let from = |v: &Value| -> Vec<(String, String)> {
        v["enum"].as_array().or(v["oneOf"].as_array()).or(v["anyOf"].as_array()).into_iter().flatten().map(|o| (o.as_str().or(o["title"].as_str()).unwrap_or("").to_owned(), String::new())).collect()
    };
    let many = f["type"] == "array";
    let all = if f["type"] == "boolean" { vec![("Yes".into(), String::new()), ("No".into(), String::new())] } else { from(if many { &f["items"] } else { f }) };
    json!({ "question": question, "header": words("title").unwrap_or_default(), "multiSelect": many, "options": options(all) })
}
/// The answer to a field, as its kind of value. None when it cannot be one.
fn as_field(f: &Value, said: &str) -> Option<Value> {
    // a choice can be shown by a title that is not its value
    let value = |v: &Value, t: &str| v["oneOf"].as_array().or(v["anyOf"].as_array()).into_iter().flatten().find(|o| o["title"] == t).map_or_else(|| t.to_owned(), |o| s(&o["const"]));
    Some(match f["type"].as_str() {
        Some("boolean") => json!(matches!(said.to_lowercase().as_str(), "yes" | "true" | "y")),
        Some("integer") => json!(said.trim().parse::<i64>().ok()?),
        Some("number") => json!(said.trim().parse::<f64>().ok()?),
        Some("array") => said.split(", ").map(|t| value(&f["items"], t)).collect(),
        _ => json!(value(f, said)),
    })
}

pub struct Codex {
    n: u64, sent: HashMap<u64, Sent>, cwd: String, chat: Option<String>,
    thread: Option<String>, turn: Option<String>,
    /// Open asks, by the id Codex gave its request.
    asks: HashMap<String, Open>,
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
                self.asks.insert(ask.clone(), Open::Do(m["id"].clone(), older));
                let command = matches!(method, "item/commandExecution/requestApproval" | "execCommandApproval");
                let about = match method {
                    "item/commandExecution/requestApproval" => command_of(p),
                    "execCommandApproval" => p["parsedCmd"][0]["cmd"].as_str().map_or_else(|| p["command"].as_array().into_iter().flatten().map(s).collect::<Vec<_>>().join(" "), str::to_owned),
                    _ => p["reason"].as_str().map(str::to_owned).or_else(|| p["fileChanges"].as_object().filter(|f| !f.is_empty()).map(|f| f.keys().cloned().collect::<Vec<_>>().join(", "))).unwrap_or_else(|| "a file".into()),
                };
                out.push(Event::Ask { ask, tool: if command { "Bash" } else { "Edit" }.into(), about, input: p.clone(), always: true });
            }
            "item/tool/requestUserInput" if p["questions"].as_array().is_some_and(|q| !q.is_empty()) => {
                let ask = m["id"].to_string();
                let all: Vec<&Value> = p["questions"].as_array().into_iter().flatten().collect();
                self.asks.insert(ask.clone(), Open::Questions(m["id"].clone(), all.iter().map(|q| (s(&q["question"]), s(&q["id"]))).collect()));
                let shown = all.iter().map(|q| json!({ "question": q["question"], "header": q["header"], "multiSelect": false, "options": options(q["options"].as_array().into_iter().flatten().map(|o| (s(&o["label"]), s(&o["description"]))).collect()) })).collect();
                out.push(Event::Ask { ask, tool: "AskUserQuestion".into(), about: s(&all[0]["question"]), input: card(shown), always: false });
            }
            "mcpServer/elicitation/request" => {
                let (ask, id) = (m["id"].to_string(), m["id"].clone());
                let (server, tool) = (s(&p["serverName"]), s(&p["_meta"]["tool_name"]));
                let fields: Vec<(String, Value)> = p["requestedSchema"]["properties"].as_object().into_iter().flatten().map(|(k, v)| (k.clone(), v.clone())).collect();
                if p["_meta"]["codex_approval_kind"] == "mcp_tool_call" {
                    if server == "shellbay" && !ASKED_ABOUT.contains(&tool.as_str()) {
                        lines.push(json!({ "jsonrpc": "2.0", "id": id, "result": { "action": "accept", "content": {} } }).to_string());
                    } else {
                        let always = p["_meta"]["persist"].as_array().is_some_and(|a| a.iter().any(|x| x == "session"));
                        self.asks.insert(ask.clone(), Open::Tool(id, always));
                        let given = &p["_meta"]["tool_params"];
                        let about = if given.as_object().is_some_and(|o| !o.is_empty()) { given.as_object().into_iter().flatten().map(|(k, v)| format!("{k}: {}", v.as_str().map_or_else(|| v.to_string(), str::to_owned))).collect::<Vec<_>>().join("\n") } else { s(&p["message"]) };
                        out.push(Event::Ask { ask, tool: if tool.is_empty() { server } else { format!("{tool} ({server})") }, about: about.chars().take(2000).collect(), input: given.clone(), always });
                    }
                } else if fields.is_empty() {
                    self.asks.insert(ask.clone(), Open::Tool(id, false));
                    out.push(Event::Ask { ask, tool: server, about: [s(&p["message"]), s(&p["url"])].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n"), input: p.clone(), always: false });
                } else {
                    let shown: Vec<Value> = fields.iter().map(|(k, f)| of_field(k, f)).collect();
                    self.asks.insert(ask.clone(), Open::Form(id, fields.into_iter().zip(&shown).map(|((k, f), q)| (s(&q["question"]), k, f)).collect()));
                    out.push(Event::Ask { ask, tool: "AskUserQuestion".into(), about: s(&p["message"]), input: card(shown), always: false });
                }
            }
            "item/permissions/requestApproval" => {
                let ask = m["id"].to_string();
                self.asks.insert(ask.clone(), Open::More(m["id"].clone(), p["permissions"].clone()));
                let net = p["permissions"]["network"]["enabled"] == true;
                let files = &p["permissions"]["fileSystem"];
                let mut about: Vec<String> = [s(&p["reason"])].into_iter().filter(|t| !t.is_empty()).collect();
                if net { about.push("Use the network".into()) }
                if !files.is_null() { about.push(format!("Files: {files}")) }
                out.push(Event::Ask { ask, tool: "more permissions".into(), about: about.join("\n").chars().take(2000).collect(), input: p.clone(), always: true });
            }
            // it can also ask in a message, and then waits in its turn until it is told
            "item/completed" if p["item"]["type"] == "agentMessage" && p["item"]["questions"].as_array().is_some_and(|q| !q.is_empty()) => {
                let ask = format!("written {}", s(&p["item"]["id"]));
                self.asks.insert(ask.clone(), Open::Written);
                let all: Vec<Value> = p["item"]["questions"].as_array().into_iter().flatten().map(|q| json!({ "question": q["title"], "header": "", "multiSelect": false, "options": options(q["options"].as_array().into_iter().flatten().map(|o| (s(o), String::new())).collect()) })).collect();
                out.push(Event::Ask { ask, tool: "AskUserQuestion".into(), about: s(&all[0]["question"]), input: card(all), always: false });
            }
            "turn/started" => { self.turn = p["turn"]["id"].as_str().map(str::to_owned); self.wrote = false; out.push(Event::Turn) }
            "turn/completed" => {
                self.turn = None;
                out.extend(self.written_over());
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

    /// Questions it wrote as messages are not open anymore: the person wrote something, or the turn is over.
    fn written_over(&mut self) -> Vec<Event> {
        let gone: Vec<String> = self.asks.iter().filter(|(_, o)| matches!(o, Open::Written)).map(|(k, _)| k.clone()).collect();
        gone.into_iter().map(|ask| { self.asks.remove(&ask); Event::Asked { ask } }).collect()
    }
    fn say(&mut self, thread: String, text: &str) -> String {
        match self.turn.clone() {
            Some(turn) => self.request(Sent::Steer(text.to_owned()), "turn/steer", json!({ "threadId": thread, "input": Self::text_input(text), "expectedTurnId": turn })),
            None => self.start(thread, text),
        }
    }

    pub fn ask(&mut self, a: Ask) -> (Vec<Event>, Vec<String>) {
        let Some(thread) = self.thread.clone() else { return (vec![], vec![]) };
        let answer = |id: Value, result: Value| vec![json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string()];
        match a {
            Ask::Say(text) => (self.written_over(), vec![self.say(thread, &text)]),
            Ask::Answer { ask, allow } => {
                let Some(open) = self.asks.remove(&ask) else { return (vec![], vec![]) };
                let (id, older) = match open {
                    Open::Do(id, older) => (id, older),
                    Open::Tool(id, always) => {
                        let mut r = if allow == Allow::Deny { json!({ "action": "decline" }) } else { json!({ "action": "accept", "content": {} }) };
                        if allow == Allow::Always && always { r["_meta"] = json!({ "persist": "session" }) }
                        return (vec![Event::Asked { ask }], answer(id, r))
                    }
                    Open::More(id, wanted) => {
                        let r = match allow { Allow::Once => json!({ "permissions": wanted, "scope": "turn" }), Allow::Always => json!({ "permissions": wanted, "scope": "session" }), Allow::Deny => json!({ "permissions": {} }) };
                        return (vec![Event::Asked { ask }], answer(id, r))
                    }
                    // skipped
                    Open::Questions(id, _) => return (vec![Event::Asked { ask }], answer(id, json!({ "answers": {} }))),
                    Open::Form(id, _) => return (vec![Event::Asked { ask }], answer(id, json!({ "action": "decline" }))),
                    Open::Written => return (vec![Event::Asked { ask }], vec![self.say(thread, "I'd rather not answer that. Go on with what you think is best.")]),
                };
                let decision = match (older, allow) {
                    (false, Allow::Once) => json!("accept"), (false, Allow::Always) => json!("acceptForSession"), (false, Allow::Deny) => json!("decline"),
                    (true, Allow::Once) => json!("approved"), (true, Allow::Always) => json!("approved_for_session"), (true, Allow::Deny) => json!({ "denied": { "rejection": "Denied in shellBay" } }),
                };
                (vec![Event::Asked { ask }], vec![json!({ "jsonrpc": "2.0", "id": id, "result": { "decision": decision } }).to_string()])
            }
            Ask::Choose { ask, answers } => {
                let said = |q: &str| s(&answers[q]);
                let lines = match self.asks.remove(&ask) {
                    Some(Open::Questions(id, names)) => answer(id, json!({ "answers": names.iter().map(|(q, name)| (name.clone(), json!({ "answers": [answers.get(q).map(s).unwrap_or_default()] }))).collect::<serde_json::Map<_, _>>() })),
                    Some(Open::Form(id, fields)) => {
                        let mut content = serde_json::Map::new();
                        for (q, name, f) in &fields { if let Some(v) = answers.get(q).and_then(|a| as_field(f, &s(a))) { content.insert(name.clone(), v); } }
                        answer(id, json!({ "action": "accept", "content": content }))
                    }
                    Some(Open::Written) => { let text = answers.keys().map(|q| if answers.len() == 1 { said(q) } else { format!("{q} {}", said(q)) }).collect::<Vec<_>>().join("\n"); vec![self.say(thread, &text)] }
                    // an approval is not answered with words
                    Some(other) => { self.asks.insert(ask, other); return (vec![], vec![]) }
                    None => return (vec![], vec![]),
                };
                (vec![Event::Asked { ask }], lines)
            }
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
            let (e, lines) = c.heard(&json!({ "jsonrpc": "2.0", "id": id, "method": "attestation/generate", "params": {} }).to_string());
            assert!(e.is_empty());
            assert_eq!(serde_json::from_str::<Value>(&lines[0]).unwrap(), json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "shellBay does not support attestation/generate yet" } }));
        }
    }
    fn hears(c: &mut Codex, m: Value) -> (Vec<Event>, Vec<Value>) { let (e, l) = c.heard(&m.to_string()); (e, l.iter().map(|x| serde_json::from_str(x).unwrap()).collect()) }
    fn told(c: &mut Codex, a: Ask) -> Vec<Value> { c.ask(a).1.iter().map(|x| serde_json::from_str(x).unwrap()).collect() }
    fn chose(ask: &str, all: Value) -> Ask { Ask::Choose { ask: ask.into(), answers: all.as_object().unwrap().clone() } }
    #[test]
    fn a_question_it_writes_shows_as_a_card_and_is_answered_in_its_turn() {
        let (mut c, _) = opened();
        for l in FIXTURE.lines().take(3) { c.heard(l); }
        let asks = |c: &mut Codex| hears(c, json!({ "method": "item/completed", "params": { "item": { "type": "agentMessage", "id": "call_1", "text": "Which?\n- Red\n- Blue", "delivery": "async", "questions": [{ "title": "Which?", "options": ["Red", "Blue"] }] } } })).0;
        c.turn = Some("t1".into());
        let e = asks(&mut c);
        assert!(matches!(&e[0], Event::Ask { ask, tool, input, .. } if ask == "written call_1" && tool == "AskUserQuestion" && input["questions"][0]["options"][1]["label"] == "Blue"), "{e:?}");
        let l = told(&mut c, chose("written call_1", json!({ "Which?": "Blue" })));
        assert_eq!((l[0]["method"].as_str(), l[0]["params"]["input"][0]["text"].as_str()), (Some("turn/steer"), Some("Blue")));
        // words typed in the message box answer it too, so the card goes
        asks(&mut c);
        assert_eq!(c.ask(Ask::Say("Green".into())).0, [Event::Asked { ask: "written call_1".into() }]);
        // and it does not outlive its turn
        asks(&mut c);
        assert!(hears(&mut c, json!({ "method": "turn/completed", "params": { "turn": { "status": "completed" } } })).0.contains(&Event::Asked { ask: "written call_1".into() }));
    }
    #[test]
    fn questions_it_waits_on_are_answered_by_name() {
        let (mut c, _) = opened(); for l in FIXTURE.lines().take(3) { c.heard(l); }
        let q = json!({ "jsonrpc": "2.0", "id": 7, "method": "item/tool/requestUserInput", "params": { "questions": [{ "id": "db", "header": "Database", "question": "Which database?", "options": [{ "label": "Postgres", "description": "Usual" }] }, { "id": "name", "header": "", "question": "Its name?", "options": null }] } });
        let (e, l) = hears(&mut c, q.clone());
        assert!(l.is_empty() && matches!(&e[0], Event::Ask { ask, tool, .. } if ask == "7" && tool == "AskUserQuestion"));
        assert_eq!(told(&mut c, chose("7", json!({ "Which database?": "Postgres", "Its name?": "shop" })))[0]["result"], json!({ "answers": { "db": { "answers": ["Postgres"] }, "name": { "answers": ["shop"] } } }));
        hears(&mut c, q);
        assert_eq!(told(&mut c, Ask::Answer { ask: "7".into(), allow: Allow::Deny })[0]["result"], json!({ "answers": {} }), "skipped");
    }
    fn tool_ask(server: &str, tool: &str) -> Value { json!({ "id": 0, "method": "mcpServer/elicitation/request", "params": { "serverName": server, "mode": "form", "_meta": { "codex_approval_kind": "mcp_tool_call", "persist": ["session", "always"], "tool_name": tool, "tool_params": { "command": "npm run dev" } }, "message": "Allow it?", "requestedSchema": { "type": "object", "properties": {} } } }) }
    #[test]
    fn shellbays_harmless_tools_go_ahead_and_the_rest_ask() {
        let (mut c, _) = opened(); for l in FIXTURE.lines().take(3) { c.heard(l); }
        for t in ["browser_open", "list_chats", "update_plan"] {
            let (e, l) = hears(&mut c, tool_ask("shellbay", t));
            assert!(e.is_empty()); assert_eq!(l[0], json!({ "jsonrpc": "2.0", "id": 0, "result": { "action": "accept", "content": {} } }), "{t}");
        }
        for (server, t) in [("shellbay", "open_terminal"), ("other", "list_chats")] {
            let (e, l) = hears(&mut c, tool_ask(server, t));
            assert!(l.is_empty() && matches!(&e[0], Event::Ask { tool, about, always: true, .. } if tool.contains(t) && about.contains("npm run dev")), "{e:?}");
        }
        assert_eq!(told(&mut c, Ask::Answer { ask: "0".into(), allow: Allow::Always })[0]["result"], json!({ "action": "accept", "content": {}, "_meta": { "persist": "session" } }));
        hears(&mut c, tool_ask("other", "drop"));
        assert_eq!(told(&mut c, Ask::Answer { ask: "0".into(), allow: Allow::Deny })[0]["result"], json!({ "action": "decline" }));
    }
    #[test]
    fn a_servers_form_is_filled_in_with_the_right_kinds() {
        let (mut c, _) = opened(); for l in FIXTURE.lines().take(3) { c.heard(l); }
        let (e, _) = hears(&mut c, json!({ "id": 3, "method": "mcpServer/elicitation/request", "params": { "serverName": "crm", "mode": "form", "message": "Details", "requestedSchema": { "type": "object", "properties": {
            "count": { "type": "integer", "description": "How many?" }, "live": { "type": "boolean", "title": "Live?" }, "plan": { "type": "string", "title": "Plan", "oneOf": [{ "const": "p1", "title": "Basic" }] } } } } }));
        assert!(matches!(&e[0], Event::Ask { tool, input, .. } if tool == "AskUserQuestion" && input["questions"].as_array().unwrap().len() == 3));
        assert_eq!(told(&mut c, chose("3", json!({ "How many?": "4", "Live?": "Yes", "Plan": "Basic" })))[0]["result"], json!({ "action": "accept", "content": { "count": 4, "live": true, "plan": "p1" } }));
    }
    #[test]
    fn more_permissions_are_given_only_when_allowed() {
        let (mut c, _) = opened(); for l in FIXTURE.lines().take(3) { c.heard(l); }
        let ask = json!({ "id": 9, "method": "item/permissions/requestApproval", "params": { "reason": "Install packages", "permissions": { "network": { "enabled": true } } } });
        let (e, _) = hears(&mut c, ask.clone());
        assert!(matches!(&e[0], Event::Ask { about, .. } if about.contains("Install packages") && about.contains("network")));
        assert_eq!(told(&mut c, Ask::Answer { ask: "9".into(), allow: Allow::Once })[0]["result"], json!({ "permissions": { "network": { "enabled": true } }, "scope": "turn" }));
        hears(&mut c, ask);
        assert_eq!(told(&mut c, Ask::Answer { ask: "9".into(), allow: Allow::Deny })[0]["result"], json!({ "permissions": {} }));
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
