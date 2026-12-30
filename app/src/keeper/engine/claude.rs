//! Claude Code as an engine: stream-json in and out, with control requests for settings and asks.
use super::{Allow, Ask, Choice, Event, Offer};
use serde_json::{Value, json};
use std::collections::HashMap;

/// What a control request of ours was, to read its reply.
enum Sent { Init, Model(String), Mode(String), Effort(String), Other }

#[derive(Default)]
pub struct Claude {
    n: u64, sent: HashMap<String, Sent>,
    /// Open asks: what it wanted to do, and what it suggests for allowing it for good.
    asks: HashMap<String, (Value, Value)>,
    model: String, effort: String, mode: String,
    pub modes: Vec<String>,
    /// Whether it has said what it offers, and whether a turn runs and was asked to stop.
    ready: bool, busy: bool, stopping: bool,
    /// Whether it wrote since the turn began or since its last step, so a new message of its own starts a new paragraph.
    wrote: bool,
    /// Whether text was streamed since its last whole message. A whole one with nothing streamed before it, as a command it answers itself sends, is shown as it is.
    streamed: bool,
}

fn s(v: &Value) -> String { v.as_str().unwrap_or("").to_owned() }
/// What a step is about, in a few words: the command, the file, or what it says it does.
pub fn about(tool: &str, input: &Value) -> String {
    let pick = match tool { "Bash" | "PowerShell" => "command", "Edit" | "Write" | "Read" | "NotebookEdit" => "file_path", "Glob" | "Grep" => "pattern", "WebFetch" => "url", "WebSearch" => "query", _ => "description" };
    let t = match tool {
        "ExitPlanMode" => input["plan"].as_str().unwrap_or("").chars().take(300).collect(),
        "AskUserQuestion" => s(&input["questions"][0]["question"]),
        _ => s(&input[pick]),
    };
    if t.is_empty() { s(&input["description"]) } else { t }
}

impl Claude {
    pub fn new() -> Claude { Claude::default() }
    fn request(&mut self, what: Sent, request: Value) -> String {
        self.n += 1;
        let id = format!("shellbay-{}", self.n);
        self.sent.insert(id.clone(), what);
        json!({ "type": "control_request", "request_id": id, "request": request }).to_string()
    }
    fn now(&self) -> Event { Event::Now { model: self.model.clone(), effort: self.effort.clone(), mode: self.mode.clone() } }
    /// What it is asked first: what it offers.
    pub fn opening(&mut self) -> Vec<String> { vec![self.request(Sent::Init, json!({ "subtype": "initialize" }))] }

    pub fn heard(&mut self, line: &str) -> (Vec<Event>, Vec<String>) {
        let Ok(m) = serde_json::from_str::<Value>(line) else { return (vec![], vec![]) };
        let mut out = vec![];
        match m["type"].as_str().unwrap_or("") {
            "system" if m["subtype"] == "init" => {
                let was = (self.model.clone(), self.mode.clone());
                self.model = s(&m["model"]);
                if self.mode.is_empty() { self.mode = s(&m["permissionMode"]) }
                // before it has said what it offers, its answer shows them all
                if self.ready && was != (self.model.clone(), self.mode.clone()) { out.push(self.now()) }
            }
            "control_response" => {
                let r = &m["response"];
                let what = self.sent.remove(&s(&r["request_id"])).unwrap_or(Sent::Other);
                if r["subtype"] != "success" {
                    // what the menus show goes back to what it kept, and why is said
                    if matches!(what, Sent::Model(_) | Sent::Mode(_) | Sent::Effort(_)) { out.extend([Event::Refused { why: s(&r["error"]) }, self.now()]) }
                    return (out, vec![])
                }
                let body = &r["response"];
                match what {
                    Sent::Init => {
                        let models: Vec<Choice> = body["models"].as_array().into_iter().flatten().map(|x| Choice { id: s(&x["value"]), name: s(&x["displayName"]), efforts: x["supportedEffortLevels"].as_array().into_iter().flatten().map(s).collect(), resolved: s(&x["resolvedModel"]), about: s(&x["description"]) }).collect();
                        if let Some(mode) = body["current_permission_mode"].as_str() { self.mode = mode.into() }
                        // its older name for asking each time
                        if self.mode == "default" && self.modes.iter().any(|m| m == "manual") { self.mode = "manual".into() }
                        self.ready = true;
                        // until its first turn names the model, it is the one it calls default
                        if self.model.is_empty() && let Some(m) = models.iter().find(|m| m.id == "default") { self.model = m.id.clone() }
                        let commands = body["commands"].as_array().into_iter().flatten().map(|x| Offer { name: s(&x["name"]), about: s(&x["description"]), hint: s(&x["argumentHint"]) }).filter(|o| !o.name.is_empty()).collect();
                        out.push(Event::Choices { models, modes: self.modes.clone(), commands });
                        out.push(self.now());
                    }
                    Sent::Model(m) => { self.model = m; out.push(self.now()) }
                    Sent::Mode(m) => { self.mode = m; out.push(self.now()) }
                    Sent::Effort(e) => { self.effort = e; out.push(self.now()) }
                    Sent::Other => {}
                }
            }
            "stream_event" => {
                let (ev, d) = (&m["event"], &m["event"]["delta"]);
                if ev["type"] == "content_block_start" && ev["content_block"]["type"] == "text" && self.wrote { out.push(Event::Text { d: "\n\n".into() }) }
                if ev["type"] == "content_block_delta" && d["type"] == "text_delta" { (self.wrote, self.streamed) = (true, true); out.push(Event::Text { d: s(&d["text"]) }) }
            }
            "assistant" => {
              let blocks = m["message"]["content"].as_array().cloned().unwrap_or_default();
              if !std::mem::take(&mut self.streamed) {
                  for b in blocks.iter().filter(|b| b["type"] == "text" && !s(&b["text"]).is_empty()) {
                      if self.wrote { out.push(Event::Text { d: "\n\n".into() }) }
                      self.wrote = true;
                      out.push(Event::Text { d: s(&b["text"]) });
                  }
              }
              for b in blocks.iter().filter(|b| b["type"] == "tool_use") {
                let tool = s(&b["name"]);
                self.wrote = false;
                if tool == "TodoWrite" { out.push(Event::Plan { items: b["input"]["todos"].clone() }) }
                out.push(Event::Step { n: s(&b["id"]), about: about(&tool, &b["input"]), tool });
              }
            }
            "user" => for b in m["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_result") {
                let c = &b["content"];
                let text = c.as_str().map(str::to_owned).unwrap_or_else(|| c.as_array().into_iter().flatten().filter_map(|x| x["text"].as_str()).collect::<Vec<_>>().join("\n"));
                out.push(Event::StepEnd { n: s(&b["tool_use_id"]), out: text, failed: b["is_error"] == true });
            },
            "control_request" if m["request"]["subtype"] == "can_use_tool" => {
                let (q, ask) = (&m["request"], s(&m["request_id"]));
                let tool = s(&q["tool_name"]);
                let always = q["permission_suggestions"].as_array().is_some_and(|a| !a.is_empty());
                self.asks.insert(ask.clone(), (q["input"].clone(), q["permission_suggestions"].clone()));
                out.push(Event::Ask { ask, about: about(&tool, &q["input"]), tool, input: q["input"].clone(), always });
            }
            // anything else it asks is answered, or it waits for good
            "control_request" => {
                let what = s(&m["request"]["subtype"]);
                return (out, vec![json!({ "type": "control_response", "response": { "subtype": "error", "request_id": m["request_id"], "error": format!("shellBay does not support {what} yet") } }).to_string()]);
            }
            "rate_limit_event" => out.push(Event::Limits { v: m["rate_limit_info"].clone() }),
            "result" => {
                // the turn a stop ends comes back as an error, which it is not
                let stopped = std::mem::take(&mut self.stopping);
                self.busy = false;
                // it says how much each model it used can hold: its own, not a helper's
                let used = m["modelUsage"].as_object();
                let own = used.and_then(|u| u.get(&self.model).or_else(|| u.iter().find(|(k, _)| k.split('[').next() == self.model.split('[').next()).map(|(_, v)| v)));
                if let Some(n) = own.and_then(|u| u["contextWindow"].as_u64()).filter(|n| *n > 0) { out.push(Event::Fits { n }) }
                out.push(Event::TurnEnd { failed: (!stopped && (m["subtype"] != "success" || m["is_error"] == true)).then(|| { let t = s(&m["result"]); if t.is_empty() { s(&m["subtype"]) } else { t } }) })
            }
            _ => {}
        }
        (out, vec![])
    }

    pub fn ask(&mut self, a: Ask) -> (Vec<Event>, Vec<String>) {
        match a {
            Ask::Say(text) => { (self.busy, self.wrote, self.streamed) = (true, false, false); (vec![Event::Turn], vec![json!({ "type": "user", "message": { "role": "user", "content": text } }).to_string()]) }
            Ask::Answer { ask, allow } => {
                let Some((input, suggested)) = self.asks.remove(&ask) else { return (vec![], vec![]) };
                let response = match allow {
                    Allow::Once => json!({ "behavior": "allow", "updatedInput": input }),
                    Allow::Always => json!({ "behavior": "allow", "updatedInput": input, "updatedPermissions": suggested }),
                    Allow::Deny => json!({ "behavior": "deny", "message": "Denied in shellBay" }),
                };
                (vec![Event::Asked { ask: ask.clone() }], vec![json!({ "type": "control_response", "response": { "subtype": "success", "request_id": ask, "response": response } }).to_string()])
            }
            // its questions are answered as allowed, with the answers given beside them
            Ask::Choose { ask, answers } => {
                let Some((mut input, _)) = self.asks.remove(&ask) else { return (vec![], vec![]) };
                input["answers"] = Value::Object(answers);
                (vec![Event::Asked { ask: ask.clone() }], vec![json!({ "type": "control_response", "response": { "subtype": "success", "request_id": ask, "response": { "behavior": "allow", "updatedInput": input } } }).to_string()])
            }
            Ask::Set { model, effort, mode } => {
                let mut lines = vec![];
                if let Some(m) = model { lines.push(self.request(Sent::Model(m.clone()), json!({ "subtype": "set_model", "model": m }))) }
                if let Some(m) = mode { lines.push(self.request(Sent::Mode(m.clone()), json!({ "subtype": "set_permission_mode", "mode": m }))) }
                if let Some(e) = effort { lines.push(self.request(Sent::Effort(e.clone()), json!({ "subtype": "apply_flag_settings", "settings": { "effortLevel": e } }))) }
                (vec![], lines)
            }
            Ask::Stop => { self.stopping = self.busy; (vec![], vec![self.request(Sent::Other, json!({ "subtype": "interrupt" }))]) }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIXTURE: &str = include_str!("fixtures/claude.jsonl");
    fn fed() -> (Claude, Vec<Event>) {
        let mut c = Claude::new();
        assert!(c.opening()[0].contains(r#""subtype":"initialize""#));
        let events = FIXTURE.lines().flat_map(|l| c.heard(l).0).collect();
        (c, events)
    }
    #[test]
    fn claudes_lines_become_events() {
        let (_, e) = fed();
        let kinds: Vec<&str> = e.iter().map(|x| match x { Event::Choices { .. } => "choices", Event::Now { .. } => "now", Event::Text { .. } => "text", Event::Step { .. } => "step", Event::Ask { .. } => "ask", Event::StepEnd { .. } => "stepEnd", Event::Limits { .. } => "limits", Event::TurnEnd { .. } => "turnEnd", _ => "other" }).collect();
        assert_eq!(kinds, ["choices", "now", "text", "step", "ask", "stepEnd", "limits", "turnEnd"]);
        let Event::Choices { models, .. } = &e[0] else { panic!() };
        assert_eq!((models[0].id.as_str(), models[0].efforts.clone()), ("default", vec!["low".to_string(), "medium".into(), "high".into(), "xhigh".into(), "max".into()]));
        assert_eq!(e[1], Event::Now { model: "claude-haiku-5-5".into(), effort: String::new(), mode: "manual".into() });
        assert_eq!(e[2], Event::Text { d: "Checking git.".into() }, "only the reply, not its thinking");
        assert!(matches!(&e[3], Event::Step { tool, about, .. } if tool == "Bash" && about == "git --version"));
        assert!(matches!(&e[4], Event::Ask { tool, always: true, .. } if tool == "Bash"));
        assert!(matches!(&e[5], Event::StepEnd { out, failed: false, .. } if out == "git version 2.47.0"));
        assert_eq!(e[7], Event::TurnEnd { failed: None });
    }
    #[test]
    fn a_reply_that_comes_whole_shows_once() {
        // a command it answers itself, such as /usage-credits, comes as a whole message with nothing streamed
        let mut c = Claude::new();
        c.ask(Ask::Say("/usage-credits".into()));
        let whole = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Run /usage-credits in an interactive session."}]}}"#;
        let text: String = c.heard(whole).0.into_iter().filter_map(|e| if let Event::Text { d } = e { Some(d) } else { None }).collect();
        assert_eq!(text, "Run /usage-credits in an interactive session.");
        // a streamed one is not shown again when the whole message follows
        c.ask(Ask::Say("hi".into()));
        let mut text = String::new();
        for l in [delta("Hello."), r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Hello."}]}}"#.into()] { for e in c.heard(&l).0 { if let Event::Text { d } = e { text += &d } } }
        assert_eq!(text, "Hello.");
    }
    #[test]
    fn answering_always_sends_the_suggested_rule() {
        let (mut c, _) = fed();
        let (events, lines) = c.ask(Ask::Answer { ask: "req-7".into(), allow: Allow::Always });
        let m: Value = serde_json::from_str(&lines[0]).unwrap();
        assert_eq!(m["response"]["request_id"], "req-7");
        assert_eq!(m["response"]["response"]["behavior"], "allow");
        assert_eq!(m["response"]["response"]["updatedPermissions"][0]["rules"][0]["ruleContent"], "git --version");
        assert_eq!(events, [Event::Asked { ask: "req-7".into() }]);
        assert!(c.ask(Ask::Answer { ask: "req-7".into(), allow: Allow::Once }).1.is_empty(), "an ask is answered once");
    }
    #[test]
    fn deny_and_stop_write_what_claude_expects() {
        let (mut c, _) = fed();
        let deny: Value = serde_json::from_str(&c.ask(Ask::Answer { ask: "req-7".into(), allow: Allow::Deny }).1[0]).unwrap();
        assert_eq!(deny["response"]["response"], json!({ "behavior": "deny", "message": "Denied in shellBay" }));
        let stop: Value = serde_json::from_str(&c.ask(Ask::Stop).1[0]).unwrap();
        assert_eq!(stop["request"], json!({ "subtype": "interrupt" }));
    }
    #[test]
    fn a_new_model_shows_once_claude_takes_it() {
        let (mut c, _) = fed();
        let line = c.ask(Ask::Set { model: Some("sonnet".into()), effort: None, mode: None }).1.remove(0);
        let id = serde_json::from_str::<Value>(&line).unwrap()["request_id"].clone();
        let (e, _) = c.heard(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": id, "response": {} } }).to_string());
        assert_eq!(e, [Event::Now { model: "sonnet".into(), effort: String::new(), mode: "manual".into() }]);
    }
    fn result(subtype: &str, is_error: bool) -> String { json!({ "type": "result", "subtype": subtype, "is_error": is_error, "result": "" }).to_string() }
    #[test]
    fn a_stop_ends_the_turn_cleanly() {
        let (mut c, _) = fed();
        c.ask(Ask::Say("go".into()));
        c.ask(Ask::Stop);
        assert_eq!(c.heard(&result("error_during_execution", true)).0, [Event::TurnEnd { failed: None }], "the end a stop brings is no failure");
        assert_eq!(c.heard(&result("error_during_execution", true)).0, [Event::TurnEnd { failed: Some("error_during_execution".into()) }], "only the end right after a stop");
    }
    #[test]
    fn a_turn_says_how_much_its_own_model_holds() {
        let (mut c, _) = fed();
        c.heard(&json!({ "type": "system", "subtype": "init", "model": "claude-opus-5-6[1m]", "permissionMode": "manual" }).to_string());
        let end = |used: Value| json!({ "type": "result", "subtype": "success", "is_error": false, "result": "", "modelUsage": used }).to_string();
        let (e, _) = c.heard(&end(json!({ "claude-haiku-5-5": { "contextWindow": 200000 }, "claude-opus-5-6[1m]": { "contextWindow": 1000000 } })));
        assert_eq!(e, [Event::Fits { n: 1_000_000 }, Event::TurnEnd { failed: None }]);
        assert_eq!(c.heard(&end(json!({ "claude-haiku-5-5": { "contextWindow": 200000 } }))).0, [Event::TurnEnd { failed: None }], "a helper's says nothing about the chat");
    }
    #[test]
    fn unknown_control_requests_get_an_error_reply() {
        let (mut c, _) = fed();
        let (e, lines) = c.heard(&json!({ "type": "control_request", "request_id": "r9", "request": { "subtype": "hook_callback" } }).to_string());
        assert!(e.is_empty());
        assert_eq!(serde_json::from_str::<Value>(&lines[0]).unwrap(), json!({ "type": "control_response", "response": { "subtype": "error", "request_id": "r9", "error": "shellBay does not support hook_callback yet" } }));
    }
    #[test]
    fn plan_and_question_asks_say_what_they_are() {
        let (mut c, _) = fed();
        let ask = |c: &mut Claude, tool: &str, input: Value| match c.heard(&json!({ "type": "control_request", "request_id": "r1", "request": { "subtype": "can_use_tool", "tool_name": tool, "input": input } }).to_string()).0.remove(0) { Event::Ask { about, .. } => about, e => panic!("{e:?}") };
        let plan = "p".repeat(400);
        assert_eq!(ask(&mut c, "ExitPlanMode", json!({ "plan": plan })), "p".repeat(300));
        assert_eq!(ask(&mut c, "AskUserQuestion", json!({ "questions": [{ "question": "Which database?", "options": [] }, { "question": "Second?" }] })), "Which database?");
    }
    #[test]
    fn the_model_claude_reports_shows() {
        let (mut c, _) = fed();
        let (e, _) = c.heard(&json!({ "type": "system", "subtype": "init", "model": "claude-sonnet-5-5", "permissionMode": "manual" }).to_string());
        assert_eq!(e, [Event::Now { model: "claude-sonnet-5-5".into(), effort: String::new(), mode: "manual".into() }]);
        assert!(c.heard(&json!({ "type": "system", "subtype": "init", "model": "claude-sonnet-5-5", "permissionMode": "manual" }).to_string()).0.is_empty(), "nothing when nothing changed");
    }
    #[test]
    fn a_mode_it_refuses_is_said_and_the_menu_shows_the_mode_it_kept() {
        let (mut c, _) = fed();
        let was = match c.now() { Event::Now { mode, .. } => mode, _ => unreachable!() };
        let (_, lines) = c.ask(Ask::Set { model: None, effort: None, mode: Some("bypassPermissions".into()) });
        let id: Value = serde_json::from_str(&lines[0]).unwrap();
        let (e, _) = c.heard(&json!({ "type": "control_response", "response": { "subtype": "error", "request_id": id["request_id"], "error": "Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions" } }).to_string());
        assert_eq!(e, [Event::Refused { why: "Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions".into() }, Event::Now { model: c.model.clone(), effort: c.effort.clone(), mode: was }]);
    }
    fn delta(text: &str) -> String { json!({ "type": "stream_event", "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": text } } }).to_string() }
    fn block() -> String { json!({ "type": "stream_event", "event": { "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } } }).to_string() }
    #[test]
    fn two_messages_in_a_turn_read_as_two_paragraphs() {
        let mut c = Claude::new();
        c.ask(Ask::Say("go".into()));
        let mut t = String::new();
        for l in [block(), delta("ok"), block(), delta("Nothing to record.")] { for e in c.heard(&l).0 { if let Event::Text { d } = e { t.push_str(&d) } } }
        assert_eq!(t, "ok\n\nNothing to record.");
        c.ask(Ask::Say("again".into()));
        assert_eq!(c.heard(&block()).0, [], "a new turn starts without a break");
    }
    #[test]
    fn its_starting_mode_and_model_are_ones_it_offers() {
        let mut c = Claude::new();
        c.modes = vec!["acceptEdits".into(), "manual".into(), "plan".into()];
        let id = serde_json::from_str::<Value>(&c.opening()[0]).unwrap()["request_id"].clone();
        let (e, _) = c.heard(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": id, "response": { "models": [{ "value": "default", "displayName": "Default" }], "current_permission_mode": "default" } } }).to_string());
        assert_eq!(e.last(), Some(&Event::Now { model: "default".into(), effort: String::new(), mode: "manual".into() }));
    }
    #[test]
    fn its_questions_are_answered_with_what_was_chosen() {
        let (mut c, _) = fed();
        let input = json!({ "questions": [{ "question": "Which colour do you prefer?", "header": "Colour", "options": [{ "label": "Red" }, { "label": "Blue" }], "multiSelect": false }] });
        c.heard(&json!({ "type": "control_request", "request_id": "q1", "request": { "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": input } }).to_string());
        let mut answers = serde_json::Map::new();
        answers.insert("Which colour do you prefer?".into(), "Blue".into());
        let (e, lines) = c.ask(Ask::Choose { ask: "q1".into(), answers });
        assert_eq!(e, [Event::Asked { ask: "q1".into() }]);
        let r: Value = serde_json::from_str(&lines[0]).unwrap();
        assert_eq!(r["response"]["response"], json!({ "behavior": "allow", "updatedInput": { "questions": input["questions"], "answers": { "Which colour do you prefer?": "Blue" } } }));
    }
    #[test]
    fn it_offers_the_commands_it_takes() {
        let mut c = Claude::new();
        let id = serde_json::from_str::<Value>(&c.opening()[0]).unwrap()["request_id"].clone();
        let (e, _) = c.heard(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": id, "response": { "models": [], "commands": [{ "name": "compact", "description": "Clear the history but keep a summary", "argumentHint": "<what to keep>" }, { "name": "review" }] } } }).to_string());
        let Some(Event::Choices { commands, .. }) = e.first() else { panic!("{e:?}") };
        assert_eq!(commands, &[Offer { name: "compact".into(), about: "Clear the history but keep a summary".into(), hint: "<what to keep>".into() }, Offer { name: "review".into(), about: String::new(), hint: String::new() }]);
    }
}
