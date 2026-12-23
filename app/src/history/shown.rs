//! What a chat page shows besides messages and commands: what changed in each file, where the chat was summarized, a plan and a to-do list. Only for reading: the history keeps none of it.
use crate::{base::{logs::time, types::Agent}, re};
use serde_json::{Value, json};
use std::collections::HashMap;

/// Longer texts are left out, so a page stays small. The file is still named.
const MOST: usize = 100_000;

/// A plan as shellBay's update_plan tool takes it: a line about the work, and its steps.
fn plan_of(a: &Value) -> Value {
    json!({ "who": "todo", "text": a["intro"].as_str().unwrap_or("").chars().take(400).collect::<String>(), "items": a["items"].as_array().into_iter().flatten().map(|t| json!({ "text": t["content"], "state": t["status"] })).collect::<Vec<_>>() })
}

/// A recap at the end of a turn, or a chat the agent offers to start, from shellBay's tools of those names.
fn tool_row(tool: &str, a: &Value) -> Option<Value> {
    let cut = |v: &Value, n: usize| v.as_str().unwrap_or("").chars().take(n).collect::<String>();
    match tool {
        "wrap_up" if !cut(&a["recap"], 1).is_empty() => Some(json!({ "who": "recap", "text": cut(&a["recap"], 600) })),
        "offer_chat" if !cut(&a["title"], 1).is_empty() => Some(json!({ "who": "offer", "text": cut(&a["title"], 120), "prompt": cut(&a["prompt"], 4000) })),
        _ => None,
    }
}

/// A line that may hold one of them. Most lines are not parsed for it.
pub fn may_show(agent: Agent, line: &str) -> bool {
    match agent {
        Agent::Claude => line.contains("\"subtype\":\"local_command\"") || (line.contains("\"toolUseResult\"") && line.contains("\"answers\":{")) || line.contains("File created successfully") || line.contains("\"compact_boundary\"") || line.contains("\"isCompactSummary\":true") || (line.contains("\"tool_use\"") && ["\"Edit\"", "\"Write\"", "\"MultiEdit\"", "\"ExitPlanMode\"", "\"TodoWrite\"", "__update_plan\"", "__wrap_up\"", "__offer_chat\""].iter().any(|n| line.contains(n))),
        Agent::Codex => line.contains("\"type\":\"error\"") || line.contains("\"type\":\"stream_error\"") || line.contains("\"type\":\"compacted\"") || line.contains("*** Begin Patch") || line.contains("update_plan") || line.contains("\"tool\":\"wrap_up\"") || line.contains("\"tool\":\"offer_chat\""),
        Agent::Copilot => line.contains("\"tool.execution_start\""),
        _ => false,
    }
}

fn s(v: &Value) -> &str { v.as_str().unwrap_or("") }
fn short(t: &str) -> bool { t.len() <= MOST }

/// Adds what the line shows. "From" is where what the line said begins in "out", and "files" are the files it named there, in order.
/// "Writes" are files Claude wrote whose answer has not come yet.
pub fn add(agent: Agent, line: &str, out: &mut Vec<Value>, from: usize, files: &[usize], writes: &mut HashMap<String, usize>) {
    // Codex writes everything it kept into the line, which can be very long
    if agent == Agent::Codex && let Ok(Some(c)) = re!(r#"^\{"timestamp":"([^"]+)","type":"compacted""#).captures(line) { return out.push(json!({ "who": "mark", "text": "", "at": time(&c[1]) })) }
    let Ok(m) = serde_json::from_str::<Value>(line) else { return };
    let at = time(s(&m["timestamp"]));
    match agent {
        Agent::Claude => {
            if m["type"] == "system" && m["subtype"] == "compact_boundary" { return out.push(json!({ "who": "mark", "text": "", "at": at })) }
            if m["isCompactSummary"] == true {
                // it is not something the person said
                out.truncate(from);
                let c = &m["message"]["content"];
                let text = if c.is_string() { s(c).to_owned() } else { c.as_array().into_iter().flatten().map(|b| s(&b["text"])).collect::<Vec<_>>().join("\n") };
                let text: String = text.chars().take(MOST).collect();
                match out.last_mut().filter(|l| l["who"] == "mark") { Some(l) => l["text"] = text.into(), None => out.push(json!({ "who": "mark", "text": text, "at": at })) }
                return;
            }
            // a command of Claude's own, and what it printed in a line after it
            if m["type"] == "system" && m["subtype"] == "local_command" {
                let c = s(&m["content"]);
                if let Ok(Some(name)) = re!(r"(?s)<command-name>(/[^<]*)</command-name>").captures(c) {
                    let args = re!(r"(?s)<command-args>(.*?)</command-args>").captures(c).ok().flatten().map_or(String::new(), |a| a[1].trim().to_owned());
                    out.push(json!({ "who": "cmd", "text": format!("{} {args}", name[1].trim()).trim(), "at": at }));
                } else if let Ok(Some(p)) = re!(r"(?s)<local-command-(?:stdout|stderr)>(.*?)</local-command-(?:stdout|stderr)>").captures(c) {
                    let printed = re!(r"\x1b\[[0-9;?]*[A-Za-z]").replace_all(&p[1], "").trim().chars().take(MOST).collect::<String>();
                    if let Some(l) = out.iter_mut().rev().find(|x| x["who"] == "cmd") { if l["printed"].is_null() && !printed.is_empty() { l["printed"] = printed.into() } }
                }
                return;
            }
            // what it asked with its own question tool, and what was answered
            if let Some(a) = m["toolUseResult"]["answers"].as_object().filter(|a| !a.is_empty()) {
                let asked = m["toolUseResult"]["questions"].as_array().into_iter().flatten().map(|q| s(&q["question"]).to_owned()).filter(|q| a.contains_key(q));
                let mut items: Vec<_> = asked.map(|q| json!({ "q": q, "a": s(&a[&q]) })).collect();
                for (q, v) in a { if !items.iter().any(|i| i["q"] == q.as_str()) { items.push(json!({ "q": q, "a": s(v) })) } }
                out.push(json!({ "who": "qa", "text": "", "at": at, "items": items }));
            }
            let blocks = m["message"]["content"].as_array().map_or(&[][..], |a| a);
            // the same blocks that named a file, in the same order
            let named = blocks.iter().filter(|b| b["type"] == "tool_use" && b["name"] != "Bash" && b["name"] != "PowerShell" && [s(&b["input"]["file_path"]), s(&b["input"]["notebook_path"])].iter().any(|p| !p.trim().is_empty()));
            for (b, &i) in named.zip(files) {
                let input = &b["input"];
                let change = match s(&b["name"]) {
                    "Edit" => edits(&[input]),
                    "MultiEdit" => edits(&input["edits"].as_array().map_or(vec![], |l| l.iter().collect())),
                    "Write" if short(s(&input["content"])) => { if let Some(id) = b["id"].as_str() { writes.insert(id.into(), i); } Some(json!({ "whole": input["content"] })) }
                    _ => None,
                };
                if let Some(c) = change { out[i]["change"] = c }
            }
            for b in blocks.iter().filter(|b| b["type"] == "tool_use") {
                let input = &b["input"];
                match s(&b["name"]) {
                    "ExitPlanMode" if !s(&input["plan"]).trim().is_empty() => out.push(json!({ "who": "plan", "text": s(&input["plan"]).chars().take(MOST).collect::<String>(), "at": at })),
                    // the plan tool shellBay gives its chats, and the one Claude's desktop app gives its own
                    "mcp__shellbay__update_plan" | "mcp__ccd_turn__update_plan" => { let mut row = plan_of(input); row["at"] = at.into(); out.push(row) }
                    "mcp__shellbay__wrap_up" | "mcp__ccd_turn__wrap_up" | "mcp__shellbay__offer_chat" => if let Some(mut row) = tool_row(s(&b["name"]).rsplit("__").next().unwrap_or(""), input) { row["at"] = at.into(); out.push(row) },
                    "TodoWrite" => out.push(json!({ "who": "todo", "text": "", "at": at, "items": input["todos"].as_array().into_iter().flatten().map(|t| json!({ "text": t["content"], "state": t["status"] })).collect::<Vec<_>>() })),
                    _ => {}
                }
            }
            // a file that was written for the first time can be taken away again
            for b in blocks.iter().filter(|b| b["type"] == "tool_result") {
                let Some(&i) = b["tool_use_id"].as_str().and_then(|id| writes.get(id)) else { continue };
                let said = if b["content"].is_string() { s(&b["content"]).to_owned() } else { b["content"].as_array().into_iter().flatten().map(|x| s(&x["text"])).collect() };
                if said.starts_with("File created successfully") { out[i]["change"]["created"] = true.into() }
            }
        }
        Agent::Codex => {
            let p = &m["payload"];
            // why it stopped, or that it is trying again
            if m["type"] == "event_msg" && (p["type"] == "error" || p["type"] == "stream_error") && !s(&p["message"]).is_empty() { return out.push(json!({ "who": "error", "text": s(&p["message"]).chars().take(2000).collect::<String>(), "at": at })) }
            let text = [s(&p["input"]), s(&p["arguments"])].into_iter().find(|t| !t.is_empty()).unwrap_or("");
            if m["type"] == "event_msg" && p["type"] == "item_completed" && p["item"]["type"] == "McpToolCall" && p["item"]["server"] == "shellbay" {
                let (tool, a) = (s(&p["item"]["tool"]), &p["item"]["arguments"]);
                let row = if tool == "update_plan" { Some(plan_of(a)) } else { tool_row(tool, a) };
                if let Some(mut row) = row { row["at"] = at.into(); return out.push(row) }
            }
            if p["name"] == "update_plan" && let Ok(a) = serde_json::from_str::<Value>(text) {
                return out.push(json!({ "who": "todo", "text": "", "at": at, "items": a["plan"].as_array().into_iter().flatten().map(|t| json!({ "text": t["step"], "state": t["status"] })).collect::<Vec<_>>() }));
            }
            let Some(patch) = patch_in(text) else { return };
            for (path, kind, body) in sections(&patch) {
                if let Some(&i) = files.iter().find(|&&i| out[i]["text"] == path.as_str()) && short(&body) { out[i]["change"] = json!({ "patch": body, "kind": kind }) }
            }
        }
        Agent::Copilot => {
            let (d, i) = (&m["data"], files.first().copied());
            let a = &d["arguments"];
            // its to-do list is a checklist: "- [x] done" and "- [ ] still to do". It does not say which one it is on
            if s(&d["toolName"]) == "update_todo" {
                let items: Vec<Value> = s(&a["todos"]).lines().filter_map(|l| {
                    let l = l.trim_start().strip_prefix("- [")?;
                    let (mark, text) = l.split_once(']')?;
                    Some(json!({ "text": text.trim(), "state": if mark.trim().eq_ignore_ascii_case("x") { "completed" } else { "pending" } }))
                }).collect();
                if !items.is_empty() { out.push(json!({ "who": "todo", "text": "", "at": at, "items": items })) }
                return;
            }
            let change = match s(&d["toolName"]) {
                "edit" | "str_replace" => edits(&[&json!({ "old_string": a["old_str"], "new_string": a["new_str"] })]),
                "create" if short(s(&a["file_text"])) => Some(json!({ "whole": a["file_text"], "created": true })),
                _ => None,
            };
            if let (Some(i), Some(c)) = (i, change) { out[i]["change"] = c }
        }
        _ => {}
    }
}

/// Claude's edits, each with the text it took out and the text it put in.
/// What a tool would change in a file, as the chat shows a change: for an edit to be allowed.
pub fn change_of(tool: &str, input: &Value) -> Option<Value> {
    match tool {
        "Edit" => edits(&[input]),
        "MultiEdit" => edits(&input["edits"].as_array().map_or(vec![], |l| l.iter().collect())),
        "Write" if short(s(&input["content"])) => Some(json!({ "whole": input["content"] })),
        _ => None,
    }
}
fn edits(l: &[&Value]) -> Option<Value> {
    let all: Vec<Value> = l.iter().map(|e| json!({ "old": e["old_string"], "new": e["new_string"], "all": e["replace_all"] == true })).collect();
    (!all.is_empty() && all.iter().all(|e| e["old"].is_string() && e["new"].is_string() && short(s(&e["old"])) && short(s(&e["new"])))).then(|| json!({ "edits": all }))
}

/// A patch, written plainly or inside the text of a call.
fn patch_in(text: &str) -> Option<String> {
    if text.contains("*** Begin Patch\n") || text.contains("*** Begin Patch\r\n") { return Some(text.to_owned()) }
    fn find(v: &Value) -> Option<String> {
        match v { Value::String(t) if t.contains("*** Begin Patch") => Some(t.clone()), Value::Array(l) => l.iter().find_map(find), Value::Object(o) => o.values().find_map(find), _ => None }
    }
    find(&serde_json::from_str(text).ok()?)
}

/// Each file of a patch: its name, "update", "add" or "delete", and its lines.
pub fn sections(patch: &str) -> Vec<(String, &'static str, String)> {
    let mut out: Vec<(String, &'static str, String)> = vec![];
    for line in patch.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let head = [("*** Update File: ", "update"), ("*** Add File: ", "add"), ("*** Delete File: ", "delete")].into_iter().find_map(|(p, k)| line.strip_prefix(p).map(|n| (n.trim().to_owned(), k)));
        if let Some((name, kind)) = head { out.push((name, kind, String::new())); continue }
        if line.starts_with("*** End Patch") || line.starts_with("*** Begin Patch") { continue }
        if let Some(last) = out.last_mut() { last.2.push_str(line); last.2.push('\n') }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn read(agent: Agent, lines: &[&str]) -> Vec<Value> { super::super::reading::said_in(agent, &lines.join("\n")) }

    #[test]
    fn what_changed_in_a_file_is_shown_with_it() {
        let l = read(Agent::Claude, &[
            r##"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"r","name":"Read","input":{"file_path":"C:\\a\\x.ts"}},{"type":"tool_use","id":"e","name":"Edit","input":{"file_path":"C:\\a\\b.ts","old_string":"let a = 1","new_string":"let a = 2"}},{"type":"tool_use","id":"w","name":"Write","input":{"file_path":"C:\\a\\new.md","content":"# New\n"}}]}}"##,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"w","content":"File created successfully at: C:\\a\\new.md"}]}}"#,
        ]);
        assert_eq!(l.len(), 3);
        assert!(l[0]["change"].is_null(), "reading a file changes nothing");
        assert_eq!(l[1]["change"], json!({ "edits": [{ "old": "let a = 1", "new": "let a = 2", "all": false }] }));
        assert_eq!(l[2]["change"], json!({ "whole": "# New\n", "created": true }));
        let codex = read(Agent::Codex, &[r#"{"type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","input":"*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** Add File: b.md\n+hi\n*** End Patch"}}"#]);
        assert_eq!(codex[0]["change"], json!({ "patch": "@@\n-old\n+new\n", "kind": "update" }));
        assert_eq!(codex[1]["change"], json!({ "patch": "+hi\n", "kind": "add" }));
    }
    #[test]
    fn codex_errors_show() {
        let l = read(Agent::Codex, &[
            r#"{"timestamp":"2026-12-19T10:00:00Z","type":"event_msg","payload":{"type":"error","message":"You've hit your usage limit. Try again in 3 hours."}}"#,
            r#"{"timestamp":"2026-12-19T10:00:01Z","type":"event_msg","payload":{"type":"stream_error","message":"Reconnecting... 2/5"}}"#,
        ]);
        let e: Vec<_> = l.iter().filter(|x| x["who"] == "error").map(|x| x["text"].as_str().unwrap()).collect();
        assert_eq!(e, ["You've hit your usage limit. Try again in 3 hours.", "Reconnecting... 2/5"]);
    }
    #[test]
    fn a_command_shows_with_what_it_printed() {
        let l = read(Agent::Claude, &[
            r#"{"type":"system","subtype":"local_command","timestamp":"2026-12-19T10:00:00Z","content":"<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>"}"#,
            r#"{"type":"system","subtype":"local_command","timestamp":"2026-12-19T10:00:01Z","content":"<local-command-stdout>\u001b[1mContext\u001b[22m: 12% used</local-command-stdout>"}"#,
        ]);
        let cmd: Vec<_> = l.iter().filter(|x| x["who"] == "cmd").collect();
        assert_eq!(cmd.len(), 1, "{l:?}");
        assert_eq!((&cmd[0]["text"], &cmd[0]["printed"]), (&json!("/context"), &json!("Context: 12% used")));
    }
    #[test]
    fn claudes_questions_show_with_your_answers() {
        let l = read(Agent::Claude, &[
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"q","name":"AskUserQuestion","input":{"questions":[{"question":"Which fruit?","options":[{"label":"Apple"}]}]}}]}}"#,
            r#"{"type":"user","timestamp":"2026-12-19T10:00:00Z","message":{"content":[{"type":"tool_result","tool_use_id":"q","content":"Your questions have been answered"}]},"toolUseResult":{"questions":[{"question":"Which fruit?"},{"question":"Which colors?"}],"answers":{"Which fruit?":"mango","Which colors?":"Red, Blue"}}}"#,
        ]);
        let qa: Vec<_> = l.iter().filter(|x| x["who"] == "qa").collect();
        assert_eq!(qa.len(), 1, "{l:?}");
        assert_eq!(qa[0]["items"], json!([{ "q": "Which fruit?", "a": "mango" }, { "q": "Which colors?", "a": "Red, Blue" }]));
    }
    #[test]
    fn a_summarized_chat_shows_where_and_a_plan_and_list_show_as_such() {
        let l = read(Agent::Claude, &[
            r#"{"type":"user","message":{"content":"first"}}"#,
            r#"{"type":"system","subtype":"compact_boundary","content":"Conversation compacted","timestamp":"2026-12-19T10:00:00Z"}"#,
            r#"{"type":"user","isCompactSummary":true,"message":{"content":"This session is being continued. Summary: built X"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"p","name":"ExitPlanMode","input":{"plan":"1. Do A\n2. Do B"}},{"type":"tool_use","id":"t","name":"TodoWrite","input":{"todos":[{"content":"Do A","status":"completed","activeForm":"Doing A"},{"content":"Do B","status":"in_progress"}]}}]}}"#,
        ]);
        let who: Vec<_> = l.iter().map(|x| x["who"].as_str().unwrap()).collect();
        assert_eq!(who, ["you", "mark", "plan", "todo"], "the summary is not something you said");
        assert_eq!(l[1]["text"], "This session is being continued. Summary: built X");
        assert_eq!(l[2]["text"], "1. Do A\n2. Do B");
        assert_eq!(l[3]["items"], json!([{ "text": "Do A", "state": "completed" }, { "text": "Do B", "state": "in_progress" }]));
        let codex = read(Agent::Codex, &[
            r#"{"timestamp":"2026-12-19T10:00:00Z","type":"compacted","payload":{"message":"","replacement_history":[]}}"#,
            r#"{"type":"response_item","payload":{"type":"function_call","name":"update_plan","arguments":"{\"plan\":[{\"step\":\"Look\",\"status\":\"completed\"}]}"}}"#,
        ]);
        assert_eq!((&codex[0]["who"], &codex[1]["who"], &codex[1]["items"][0]["text"]), (&json!("mark"), &json!("todo"), &json!("Look")));
    }

    #[test]
    fn a_plan_given_with_shellbays_tool_or_claude_desktops_shows_as_a_to_do_list() {
        for tool in ["mcp__shellbay__update_plan", "mcp__ccd_turn__update_plan"] {
            let line = format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","id":"u","name":"{tool}","input":{{"intro":"I'm adding it, then testing it.","items":[{{"content":"Add it","status":"in_progress"}},{{"content":"Test it","status":"pending"}}]}}}}]}}}}"#);
            let l = read(Agent::Claude, &[line.as_str()]);
            assert_eq!(l.len(), 1, "{tool}");
            assert_eq!((&l[0]["who"], &l[0]["text"]), (&json!("todo"), &json!("I'm adding it, then testing it.")));
            assert_eq!(l[0]["items"], json!([{ "text": "Add it", "state": "in_progress" }, { "text": "Test it", "state": "pending" }]));
        }
        let codex = read(Agent::Codex, &[
            r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"McpToolCall","server":"shellbay","tool":"update_plan","arguments":{"intro":"Looking first.","items":[{"content":"Look","status":"completed"}]},"status":"completed"}}}"#,
        ]);
        assert_eq!(codex.len(), 1);
        assert_eq!((&codex[0]["who"], &codex[0]["text"], &codex[0]["items"][0]["text"]), (&json!("todo"), &json!("Looking first."), &json!("Look")));
    }

    #[test]
    fn a_recap_and_an_offered_chat_show_as_such() {
        for (tool, offer) in [("mcp__shellbay__wrap_up", "mcp__shellbay__offer_chat"), ("mcp__ccd_turn__wrap_up", "mcp__shellbay__offer_chat")] {
            let line = format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","id":"w","name":"{tool}","input":{{"recap":"It is done. Nothing is pending."}}}},{{"type":"tool_use","id":"o","name":"{offer}","input":{{"title":"Tab arrows","prompt":"Make the tabs scroll."}}}}]}}}}"#);
            let l = read(Agent::Claude, &[line.as_str()]);
            assert_eq!(l.len(), 2, "{tool}");
            assert_eq!((&l[0]["who"], &l[0]["text"]), (&json!("recap"), &json!("It is done. Nothing is pending.")));
            assert_eq!((&l[1]["who"], &l[1]["text"], &l[1]["prompt"]), (&json!("offer"), &json!("Tab arrows"), &json!("Make the tabs scroll.")));
        }
        let codex = read(Agent::Codex, &[
            r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"McpToolCall","server":"shellbay","tool":"wrap_up","arguments":{"recap":"Done."},"status":"completed"}}}"#,
            r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"McpToolCall","server":"shellbay","tool":"offer_chat","arguments":{"title":"T","prompt":"P"},"status":"completed"}}}"#,
        ]);
        assert_eq!(codex.iter().map(|x| x["who"].as_str().unwrap()).collect::<Vec<_>>(), ["recap", "offer"]);
    }

    #[test]
    fn copilots_checklist_is_a_to_do_list_too() {
        let l = read(Agent::Copilot, &[
            r#"{"type":"tool.execution_start","data":{"toolName":"update_todo","arguments":{"todos":"- [x] Make the route\n- [ ] Run the checks\n- [ ] Commit `feat: cat`"}},"timestamp":"2026-01-31T03:44:46.879Z"}"#,
        ]);
        assert_eq!(l.len(), 1);
        assert_eq!(l[0]["who"], "todo");
        assert_eq!(l[0]["items"], json!([{ "text": "Make the route", "state": "completed" }, { "text": "Run the checks", "state": "pending" }, { "text": "Commit `feat: cat`", "state": "pending" }]));
    }

    #[test]
    fn a_message_claude_took_back_on_escape_is_not_shown() {
        // Escape before Claude answered puts the message back in its box. The next one hangs from the same place, so the first was never part of the chat
        let l = read(Agent::Claude, &[
            r#"{"type":"user","uuid":"a","parentUuid":"r","timestamp":"2026-12-22T13:40:00Z","message":{"content":"first"}}"#,
            r#"{"type":"assistant","uuid":"b","parentUuid":"a","timestamp":"2026-12-22T13:41:00Z","message":{"content":[{"type":"text","text":"Done."}]}}"#,
            r#"{"type":"user","uuid":"c","parentUuid":"b","timestamp":"2026-12-22T13:44:42Z","message":{"content":"engine now is worse, too smooth"}}"#,
            r#"{"type":"attachment","uuid":"h","parentUuid":"c","attachment":{"type":"hook_success"}}"#,
            r#"{"type":"user","uuid":"d","parentUuid":"b","timestamp":"2026-12-22T13:47:23Z","message":{"content":"streaky was worse"}}"#,
        ]);
        let yours: Vec<&str> = l.iter().filter(|x| x["who"] == "you").filter_map(|x| x["text"].as_str()).collect();
        assert_eq!(yours, ["first", "streaky was worse"]);
    }
}
