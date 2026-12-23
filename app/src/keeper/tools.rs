//! shellBay's tools for the agents it runs, which they start as "shellbay --tools" and talk to on their input and output (MCP).
//! With them one chat finds the others and sends them messages. Which chat asks comes from SHELLBAY_SESSION, which shellBay gives each one.
use crate::base::{home::home, wire::{self, Heard}};
use serde_json::{json, Value};
use std::{io::{BufRead, Write}, time::Duration};

fn tools() -> Value {
    json!([
        { "name": "list_chats", "description": "Lists the other chats open in shellBay on this PC: each one's name, its agent (Claude or Codex), what it is doing, its folder, and whether it can take a message.", "inputSchema": { "type": "object", "properties": {} } },
        { "name": "send_message", "description": "Sends a message to another chat in shellBay, found by its name as list_chats gives it. It arrives as if typed into that chat, saying it is from this one, and its agent can answer with this same tool. Use it to hand over work, ask what another agent found, or say what you changed. A chat that is working gets it when it is done.",
          "inputSchema": { "type": "object", "properties": { "to": { "type": "string", "description": "The other chat's name, or \"group\" for every other chat in this one's group" }, "message": { "type": "string", "description": "What to tell it" } }, "required": ["to", "message"] } },
        { "name": "update_plan", "description": "Shows the person you work for your plan as a to-do list above their message box, so they can see what you are about to do. Use it when a request takes more than one step: before you start, with every step, then again each time a step starts or is done. Keep each step to a few words, and have one step in_progress at a time. Not for a one-step request.",
          "inputSchema": { "type": "object", "properties": {
            "intro": { "type": "string", "description": "One sentence on what you are doing, such as \"I'm adding the command, then testing it.\"" },
            "items": { "type": "array", "items": { "type": "object", "properties": { "content": { "type": "string" }, "status": { "type": "string", "enum": ["pending", "in_progress", "completed"] } }, "required": ["content", "status"] } } }, "required": ["items"] } },
        { "name": "leave_group", "description": "Takes this chat out of its group of chats, so it no longer gets what the group sends. Chats that message each other are a group. Use it when the person you work for tells you to leave.", "inputSchema": { "type": "object", "properties": {} } },
        { "name": "open_terminal", "description": "Opens a terminal in shellBay that runs a command, such as a dev server or a watcher, in this chat's folder unless you name another. The person sees it in their list, marked as opened by this chat, and can watch it, type in it or close it. Use it for programs that keep running, instead of starting them in your own shell. Read what it printed with read_terminal.",
          "inputSchema": { "type": "object", "properties": { "command": { "type": "string", "description": "What it runs, as typed in PowerShell" }, "name": { "type": "string", "description": "A short name for it in the list, such as \"Dev server\"" }, "folder": { "type": "string", "description": "Where it runs, when not this chat's folder" } }, "required": ["command"] } },
        { "name": "read_terminal", "description": "Reads the last lines a terminal in shellBay printed, found by its name as list_chats or open_terminal gives it. Use it to see whether a server started or why a build failed.",
          "inputSchema": { "type": "object", "properties": { "name": { "type": "string", "description": "The terminal's name" }, "lines": { "type": "number", "description": "How many of its last lines, 60 unless you say" } }, "required": ["name"] } },
        { "name": "remove_from_group", "description": "Takes another chat out of this chat's group, and tells it so. Use it when the person you work for tells you to remove that chat.", "inputSchema": { "type": "object", "properties": { "name": { "type": "string", "description": "The other chat's name" } }, "required": ["name"] } }
    ])
}

/// Asks the keeper, as a window does.
async fn ask(t: &str, mut args: Value) -> Result<Value, String> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let peer = wire::connect(&home(), "", move |h| if let Heard::Said(_, v) = h { let _ = tx.send(v); }).await.map_err(|_| "shellBay is not running".to_string())?;
    args["t"] = t.into();
    args["re"] = 1.into();
    peer.send(&args);
    let got = tokio::time::timeout(Duration::from_secs(15), async {
        while let Some(v) = rx.recv().await { if v["re"] == 1 { return Some(v) } }
        None
    }).await.ok().flatten().ok_or("shellBay did not answer")?;
    match got["error"].as_str() { Some(e) => Err(e.into()), None => Ok(got["result"].clone()) }
}

async fn call(from: &str, name: &str, a: &Value) -> Result<String, String> {
    match name {
        "list_chats" => {
            let list = ask("chats", json!({ "from": from })).await?;
            let lines: Vec<String> = list.as_array().into_iter().flatten().map(|c| format!("\"{}\": {}, {}, in {}{}", c["name"].as_str().unwrap_or(""), c["agent"].as_str().unwrap_or(""), c["status"].as_str().unwrap_or(""), c["folder"].as_str().unwrap_or(""), if c["takesMessages"] == true { if c["inGroup"] == true { ". In this chat's group" } else { "" } } else if matches!(c["agent"].as_str(), Some("command" | "shell")) { ". A terminal: read what it printed with read_terminal" } else { ". It runs in its terminal and cannot take a message" })).collect();
            Ok(if lines.is_empty() { "No other chats are open in shellBay.".into() } else { lines.join("\n") })
        }
        "send_message" => {
            let r = ask("tell", json!({ "from": from, "to": a["to"], "text": a["message"] })).await?;
            let to = r["to"].as_str().unwrap_or("");
            Ok(if r["held"] == true { format!("Held for {to}: your group has sent {} messages without the person you work for. It goes when they write to one of you.", r["limit"]) } else { format!("Sent to {to}. An answer arrives in this chat as a message.{}", r["missed"].as_str().filter(|m| !m.is_empty()).map(|m| format!(" {m} could not take it now.")).unwrap_or_default()) })
        }
        "open_terminal" => {
            let r = ask("open-terminal", json!({ "from": from, "command": a["command"], "name": a["name"], "folder": a["folder"] })).await?;
            Ok(format!("Opened \"{}\" in {}. Read what it prints with read_terminal.", r["name"].as_str().unwrap_or(""), r["folder"].as_str().unwrap_or("")))
        }
        "read_terminal" => {
            let r = ask("read-terminal", json!({ "name": a["name"], "lines": a["lines"] })).await?;
            let text = r["text"].as_str().unwrap_or("");
            Ok(format!("\"{}\", {}:\n{}", r["name"].as_str().unwrap_or(""), r["status"].as_str().unwrap_or(""), if text.trim().is_empty() { "It has printed nothing yet." } else { text }))
        }
        // the chat shows it from the chat's own record of the call
        "update_plan" => Ok("The person can see your plan.".into()),
        "leave_group" => { ask("leave-group", json!({ "from": from })).await?; Ok("This chat left its group.".into()) }
        "remove_from_group" => {
            let r = ask("remove-from-group", json!({ "from": from, "name": a["name"] })).await?;
            Ok(format!("Took \"{}\" out of the group and told it so.", r["removed"].as_str().unwrap_or("")))
        }
        _ => Err(format!("shellBay has no tool called \"{name}\"")),
    }
}

/// One message in, its answer out. None for a notification.
fn answer(rt: &tokio::runtime::Runtime, from: &str, m: &Value) -> Option<Value> {
    let id = m.get("id")?.clone();
    let result = match m["method"].as_str().unwrap_or("") {
        "initialize" => json!({ "protocolVersion": m["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"), "capabilities": { "tools": {} }, "serverInfo": { "name": "shellbay", "version": env!("CARGO_PKG_VERSION") } }),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let (text, wrong) = if from.is_empty() { ("Only a chat that shellBay runs can use these tools".to_string(), true) } else {
                match rt.block_on(call(from, m["params"]["name"].as_str().unwrap_or(""), &m["params"]["arguments"])) { Ok(t) => (t, false), Err(e) => (e, true) }
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": wrong })
        }
        "ping" => json!({}),
        other => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("No method {other}") } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

pub fn run() {
    let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
    let from = std::env::var("SHELLBAY_SESSION").unwrap_or_default();
    let mut out = std::io::stdout();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(r) = answer(&rt, &from, &m) { if writeln!(out, "{r}").and_then(|_| out.flush()).is_err() { break } }
    }
}

#[test]
fn it_says_what_it_offers_and_refuses_what_it_does_not_know() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let r = answer(&rt, "s1", &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).unwrap();
    let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
    assert_eq!(names, ["list_chats", "send_message", "leave_group", "open_terminal", "read_terminal", "remove_from_group"]);
    assert!(answer(&rt, "s1", &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none());
    assert_eq!(answer(&rt, "s1", &json!({ "jsonrpc": "2.0", "id": 2, "method": "nope" })).unwrap()["error"]["code"], -32601);
    assert_eq!(answer(&rt, "", &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "list_chats" } })).unwrap()["result"]["isError"], true);
}
