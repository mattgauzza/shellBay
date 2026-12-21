use super::{launch::Hooks, status::Signal};
use crate::{base::{asked::files_under, text::{hex, random}, types::Agent}, re};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};
use std::{collections::HashMap, fs, io::{self, Read}, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use tiny_http::{Header, Method, Response, Server};

const BODY_MAX: u64 = 1 << 20;
const CLAUDE: [&str; 7] = ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop", "StopFailure", "Interrupt"];
const COPILOT: [&str; 5] = ["userPromptSubmitted", "preToolUse", "notification", "agentStop", "errorOccurred"];

fn text(v: &Value) -> String { v.as_str().unwrap_or("").to_owned() }
fn first(of: &[&Value]) -> String { of.iter().map(|v| text(v)).find(|t| !t.is_empty()).unwrap_or_default() }

/// How many helpers still work after Claude's turn. A server it left on, or something it only watches, is not Claude working, and can stay for days.
fn at_work(tasks: &Value) -> usize { tasks.as_array().into_iter().flatten().filter(|t| matches!(t["type"].as_str(), Some("subagent" | "workflow" | "teammate")) && !matches!(t["status"].as_str(), Some("completed" | "failed" | "killed" | "stopped"))).count() }

fn claude(m: &Value) -> Option<Signal> {
    let (tool, input) = (text(&m["tool_name"]), &m["tool_input"]);
    let key = Some(hex(&Sha1::digest(format!("{tool}{input}").as_bytes())));
    Some(match m["hook_event_name"].as_str()? {
        "UserPromptSubmit" => Signal::TurnStart { text: text(&m["prompt"]) },
        "PreToolUse" if tool == "AskUserQuestion" => Signal::Prompt { text: text(&input["questions"][0]["question"]), key, change: None },
        "PreToolUse" | "PostToolUse" => Signal::Tool { key },
        "PermissionRequest" => { let d = first(&[&input["command"], &input["file_path"], &input["url"]]); Signal::Prompt { text: if d.is_empty() { format!("Allow {tool}") } else { format!("Allow {tool}: {d}") }, key, change: crate::history::shown::change_of(&tool, input).map(|c| json!({ "file": text(&input["file_path"]), "change": c })) } }
        "Stop" => Signal::TurnEnd { text: Some(text(&m["last_assistant_message"])).filter(|t| !t.is_empty()), background: at_work(&m["background_tasks"]) },
        "StopFailure" => Signal::Error([text(&m["error"]).replace('_', " "), text(&m["error_details"])].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join(": ")),
        "Interrupt" => Signal::Interrupt,
        "StatusLine" => Signal::Limits(m["rate_limits"].clone()),
        _ => return None,
    })
}
fn copilot(event: &str, m: &Value) -> Option<Signal> {
    Some(match event {
        "userPromptSubmitted" => Signal::TurnStart { text: text(&m["prompt"]) },
        "preToolUse" if m["toolName"] == "ask_user" => Signal::Prompt { text: Some(text(&m["toolArgs"]["question"])).filter(|t| !t.is_empty()).unwrap_or("It has a question for you".into()), key: None, change: None },
        "notification" if matches!(m["notification_type"].as_str(), Some("permission_prompt" | "elicitation_dialog")) => Signal::Prompt { text: text(&m["message"]), key: None, change: None },
        "agentStop" => Signal::TurnEnd { text: None, background: 0 },
        "errorOccurred" => Signal::Error(first(&[&m["error"]["message"], &m["error"]])),
        _ => return None,
    })
}

/// The status line shellBay gives Claude to learn its limits: none when the person has one of their own, which stays.
fn status_line(exe: &str, url: &str, key: &str, own: bool) -> Option<String> { (!own).then(|| format!("\"{exe}\" --line {url} {key}")) }
/// Whether the person set a status line for Claude themselves.
fn own_status_line() -> bool { std::fs::read_to_string(crate::base::home::homes().claude.join("settings.json")).is_ok_and(|t| serde_json::from_str::<Value>(&t).is_ok_and(|v| !v["statusLine"].is_null())) }

/// Listens on this PC only for what agents report about themselves. Each session has its own key.
pub struct Reports { keys: Arc<Mutex<HashMap<String, String>>>, root: PathBuf, base: String }
impl Reports {
    pub fn start(home: &Path, tell: impl Fn(String, Signal) + Send + 'static) -> io::Result<Self> {
        let root = home.join("hooks");
        let _ = fs::remove_dir_all(&root); // left over from a keeper that stopped suddenly
        fs::create_dir_all(&root)?;
        let server = Server::http("127.0.0.1:0").map_err(io::Error::other)?;
        let port = server.server_addr().to_ip().ok_or_else(|| io::Error::other("no port"))?.port();
        let keys: Arc<Mutex<HashMap<String, String>>> = Arc::default();
        let known = keys.clone();
        std::thread::spawn(move || for mut r in server.incoming_requests() {
            let url = r.url().to_owned();
            let mut parts = url.split('/').skip(1);
            let (id, event) = (parts.next().unwrap_or("").to_owned(), parts.next().unwrap_or("").to_owned());
            let given = r.headers().iter().find(|h| h.field.equiv("x-shellbay")).map(|h| h.value.as_str().to_owned()).unwrap_or_default();
            // hashed first, so how long comparing takes says nothing about the key
            let right = known.lock().unwrap().get(&id).is_some_and(|k| Sha1::digest(k) == Sha1::digest(&given));
            if *r.method() != Method::Post || !right { let _ = r.respond(Response::empty(403)); continue }
            let mut body = vec![];
            if r.as_reader().take(BODY_MAX + 1).read_to_end(&mut body).is_err() || body.len() as u64 > BODY_MAX { let _ = r.respond(Response::empty(413)); continue }
            let Ok(m) = serde_json::from_slice::<Value>(&body) else { let _ = r.respond(Response::empty(400)); continue };
            // answered first, so the agent never waits for shellBay
            let _ = r.respond(Response::from_string("{}").with_header(Header::from_bytes("content-type", "application/json").unwrap()));
            let chat = first(&[&m["session_id"], &m["sessionId"]]);
            if !chat.is_empty() { tell(id.clone(), Signal::Chat(chat)) }
            if let Some(s) = if event.is_empty() { claude(&m) } else { copilot(&event, &m) } { tell(id, s) }
        });
        Ok(Self { keys, root, base: format!("http://127.0.0.1:{port}") })
    }

    /// "goes_on" is whether Claude continues after a usage limit. Without it, Claude's own settings decide.
    pub fn files_for(&self, agent: Agent, id: &str, goes_on: Option<bool>) -> io::Result<Hooks> {
        if !matches!(agent, Agent::Claude | Agent::Copilot) { return Ok(Hooks::default()) }
        let (key, dir, base) = (hex(&random(24)), self.root.join(id), &self.base);
        self.keys.lock().unwrap().insert(id.into(), key.clone());
        fs::create_dir_all(&dir)?;
        if agent == Agent::Claude {
            let hook = json!([{ "hooks": [{ "type": "http", "url": format!("{base}/{id}"), "headers": { "x-shellbay": key }, "timeout": 2 }] }]);
            let file = dir.join("claude.json");
            let mut settings = json!({ "hooks": CLAUDE.iter().map(|e| (e.to_string(), hook.clone())).collect::<Map<_, _>>() });
            if let Some(on) = goes_on { settings["autoContinueAtUsageLimit"] = on.into() }
            let exe = std::env::current_exe().map(|e| e.display().to_string()).unwrap_or_default();
            if let Some(c) = status_line(&exe, &format!("{base}/{id}"), &key, own_status_line()).filter(|_| !exe.is_empty()) { settings["statusLine"] = json!({ "type": "command", "command": c, "padding": 0 }) }
            fs::write(&file, settings.to_string())?;
            return Ok(Hooks { request: None, claude_settings: Some(file.display().to_string()), copilot_plugin: None });
        }
        // A Copilot hook that fails can block the agent's tool, so this always succeeds.
        let command = |e: &str| format!("try {{ [Console]::InputEncoding = [Text.UTF8Encoding]::new($false); $b = [Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 -Method Post -Uri '{base}/{id}/{e}' -Headers @{{ 'x-shellbay' = '{key}' }} -ContentType 'application/json' -Body $b | Out-Null }} catch {{ }}; exit 0");
        let hooks = COPILOT.iter().map(|e| {
            let mut h = json!({ "type": "command", "powershell": command(e), "timeoutSec": 5 });
            if *e == "preToolUse" { h["matcher"] = json!("ask_user") }
            (e.to_string(), json!([h]))
        }).collect::<Map<_, _>>();
        fs::write(dir.join("plugin.json"), json!({ "name": "shellbay", "version": "1.0.0", "description": "Tells shellBay when this session needs you", "hooks": "hooks.json" }).to_string())?;
        fs::write(dir.join("hooks.json"), json!({ "version": 1, "hooks": hooks }).to_string())?;
        Ok(Hooks { request: None, claude_settings: None, copilot_plugin: Some(dir.display().to_string()) })
    }
    pub fn forget(&self, id: &str) {
        if self.keys.lock().unwrap().remove(id).is_some() { let _ = fs::remove_dir_all(self.root.join(id)); }
    }
}

/// Codex says what it is doing in its window title, and asks for approval with a terminal alert.
#[derive(Default)]
pub struct Codex { busy: bool, chat: String, looked: i64, last: Option<(String, i64)>, pub name: String }
impl Codex {
    pub fn title(&mut self, title: &str, at: i64) -> Vec<Signal> {
        let parts: Vec<&str> = title.split(" | ").map(str::trim).collect();
        let (state, prefix, tail, mut out) = (parts[0].to_lowercase(), parts.get(1).unwrap_or(&"").trim_end_matches('.'), parts.get(2..).unwrap_or(&[]).join(" | "), vec![]);
        if !re!("^[0-9a-f]{8}-").is_match(prefix).unwrap_or(false) { return out }
        if tail.len() == 36 && tail.starts_with(prefix) && crate::base::text::is_chat_id(&tail) { if tail != self.chat { self.chat = tail.clone(); out.push(Signal::Chat(tail)) } } else if !tail.is_empty() { self.name = tail }
        // a copy has the name of the first chat from the start, so its title never says the whole ID. Its log does, once something was said
        if prefix.len() >= 23 && !self.chat.starts_with(prefix) && at - self.looked > 1000 {
            self.looked = at;
            if let Some(c) = codex_chat(prefix, &crate::base::home::homes().codex) { self.chat = c.clone(); out.push(Signal::Chat(c)) }
        }
        let now = !matches!(state.as_str(), "ready" | "starting" | "waiting");
        if now && !self.busy { out.push(Signal::TurnStart { text: String::new() }) }
        // the result's alert comes right before or right after this; without one, the user stopped it
        if !now && self.busy && state == "ready" { out.push(match &self.last { Some((t, when)) if at - when < 1000 => Signal::TurnEnd { text: Some(t.clone()), background: 0 }, _ => Signal::Interrupt }) }
        if state != "waiting" { self.busy = now }
        out
    }
    pub fn notice(&mut self, notice: &str, at: i64) -> Signal {
        let asks = notice.strip_prefix("Approval requested").map(|t| t.trim_start_matches(':').trim());
        if asks.is_none() { self.last = Some((notice.into(), at)) }
        match asks {
            Some(t) => Signal::Prompt { text: format!("Allow: {t}"), key: None, change: None },
            None if self.busy => Signal::Prompt { text: notice.into(), key: None, change: None }, // while its title says it is working, any alert is a question
            None => Signal::TurnEnd { text: Some(notice.into()), background: 0 },
        }
    }
}

/// The ID that begins like this, from the name of its log.
fn codex_chat(begins: &str, home: &std::path::Path) -> Option<String> {
    let mut found = vec![];
    files_under(&home.join("sessions"), &|n| n.strip_suffix(".jsonl").and_then(|n| n.get(n.len().checked_sub(36)?..)).is_some_and(|id| id.starts_with(begins)), &mut found);
    let name = found.first()?.file_stem()?.to_str()?.to_owned();
    name.get(name.len().checked_sub(36)?..).filter(|c| crate::base::text::is_chat_id(c)).map(str::to_owned)
}

/// The last paragraph above an agent's input box, for agents that do not report what they said.
pub fn last_words(screen: &str) -> String {
    let lines: Vec<&str> = screen.split('\n').collect();
    let Some(at) = lines.iter().rposition(|l| l.trim_start().starts_with(['❯', '›', '>'])) else { return String::new() };
    let above = lines[..at].join("\n");
    let above = re!(r"\n[\s─━]*$").replace(above.trim_end(), "").into_owned();
    // the line just above the box describes the folder and plan, not the conversation
    let said = re!(r"\n\s*\n").split(&above).flatten().filter(|b| !re!(r"(Plan: |^\s*[A-Za-z]:\\)").is_match(b).unwrap_or(true) && b.chars().any(char::is_alphanumeric)).last().unwrap_or("");
    said.trim_start().trim_start_matches(['●', '•']).trim().to_owned()
}

#[test]
fn codex_is_followed_by_its_title() {
    let (id, mut c) = ("0199aaaa-0000-7000-8000-000000000001", Codex::default());
    assert_eq!(c.title(&format!("Working | 0199aaaa-0000... | {id}"), 0), [Signal::Chat(id.into()), Signal::TurnStart { text: String::new() }]);
    assert!(matches!(c.notice("Approval requested: rm x", 5), Signal::Prompt { text, .. } if text == "Allow: rm x"));
    assert_eq!(c.title("Waiting | 0199aaaa-0000... | Tidy up", 6), []);
    assert_eq!(c.name, "Tidy up");
    assert_eq!(c.title("Ready | 0199aaaa-0000... | Tidy up", 9000), [Signal::Interrupt]);
    assert_eq!(last_words("● Should I go on?\n\n C:\\x  Plan: Pro\n────\n❯ "), "Should I go on?");
}

#[test]
fn claudes_status_line_says_its_limits() {
    let l = json!({ "five_hour": { "used_percentage": 18, "resets_at": 1797874200 } });
    assert!(matches!(claude(&json!({ "hook_event_name": "StatusLine", "rate_limits": l })), Some(Signal::Limits(v)) if v == l));
    assert!(status_line("C:\\x\\shellbay.exe", "http://127.0.0.1:5/id", "k", false).is_some_and(|c| c.contains("--line") && c.contains("http://127.0.0.1:5/id")));
    assert_eq!(status_line("C:\\x\\shellbay.exe", "http://127.0.0.1:5/id", "k", true), None, "a status line of the person's own stays");
}
#[test]
fn an_edit_to_allow_comes_with_the_change() {
    let ask = claude(&json!({ "hook_event_name": "PermissionRequest", "tool_name": "Edit", "tool_input": { "file_path": "C:\\shop\\cart.ts", "old_string": "a", "new_string": "b" } }));
    match ask { Some(Signal::Prompt { text, change: Some(c), .. }) => { assert_eq!(text, "Allow Edit: C:\\shop\\cart.ts"); assert_eq!(c, json!({ "file": "C:\\shop\\cart.ts", "change": { "edits": [{ "old": "a", "new": "b", "all": false }] } })) } x => panic!("{x:?}") }
    let bash = claude(&json!({ "hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": { "command": "ls" } }));
    assert!(matches!(bash, Some(Signal::Prompt { change: None, .. })));
}
#[test]
fn only_helpers_keep_claude_at_work_after_its_turn() {
    let after = |tasks: Value| match claude(&json!({ "hook_event_name": "Stop", "last_assistant_message": "Done.", "background_tasks": tasks })) { Some(Signal::TurnEnd { background, .. }) => background, x => panic!("{x:?}") };
    let task = |kind: &str, status: &str| json!({ "id": "1", "type": kind, "status": status });
    assert_eq!(after(json!([task("shell", "running"), task("monitor", "running"), task("something new", "running"), task("subagent", "completed")])), 0);
    assert_eq!(after(json!([task("shell", "running"), task("subagent", "running"), task("workflow", "running")])), 2);
    assert_eq!(after(Value::Null), 0);
}

#[test]
fn a_copied_codex_chat_is_known_by_its_log() {
    let home = std::env::temp_dir().join(format!("shellbay-codex-{}", uuid::Uuid::new_v4())); let day = home.join("sessions/2026/12/17");
    fs::create_dir_all(&day).unwrap();
    let id = "01a28548-8ce8-7613-bda7-f62e91234567";
    assert_eq!(codex_chat(&id[..29], &home), None);
    fs::write(day.join(format!("rollout-2026-12-17T13-33-46-{id}.jsonl")), "").unwrap();
    assert_eq!(codex_chat(&id[..29], &home).as_deref(), Some(id));
    let _ = fs::remove_dir_all(&home);
}
