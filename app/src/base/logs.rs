//! What the agents write in their logs.
use super::{asked::{files_under, typed}, home::Homes, types::Agent};
use crate::re;
use serde_json::Value;
use std::{fs, path::PathBuf};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Who { You, Agent, Ran, File }
impl Who { pub fn name(self) -> &'static str { match self { Who::You => "you", Who::Agent => "agent", Who::Ran => "ran", Who::File => "file" } } }
/// Something one line of an agent's log says. "Auto" means a script started the chat. "Own" titles were chosen by the person.
#[derive(Clone, PartialEq, Debug)]
pub enum Fact { Said { who: Who, text: String, at: i64 }, Title { text: String, own: bool }, Cwd(String), Auto, /** Another agent on this PC sent it. */ Heard { from: String, text: String, at: i64 }, /** A picture the person sent, where the agent says it is. */ Picture { path: String, at: i64 } }

const MOST_COMMAND: usize = 2000;
const MOST_TEXT: usize = 100_000;

/// Milliseconds since 1970 for a time such as 2026-12-16T09:30:00.000Z.
pub fn time(text: &str) -> i64 {
    let Ok(Some(c)) = re!(r"^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,3})\d*)?(Z|[+-]\d\d:\d\d)$").captures(text) else { return 0 };
    let n = |i: usize| c.get(i).map_or(0, |m| m.as_str().parse::<i64>().unwrap_or(0));
    let (y, m, d) = (if n(2) <= 2 { n(1) - 1 } else { n(1) }, (n(2) + 9) % 12, n(3));
    let days = y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 2) / 5 + d - 1 - 719_468;
    let part = c.get(7).map_or(0, |m| format!("{:0<3}", m.as_str()).parse().unwrap_or(0));
    let z = &c[8];
    let off = if z == "Z" { 0 } else { let v = |r: std::ops::Range<usize>| z[r].parse::<i64>().unwrap_or(0); (v(1..3) * 60 + v(4..6)) * if z.starts_with('-') { -1 } else { 1 } };
    ((days * 24 + n(4)) * 60 + n(5) - off) * 60_000 + n(6) * 1000 + part
}

/// What a person sent while Claude was working, which its log keeps in another form.
pub fn queued(m: &Value) -> String {
    let a = &m["attachment"];
    if m["type"] != "attachment" || a["type"] != "queued_command" || a["commandMode"] != "prompt" { return String::new() }
    // with pictures it is kept as parts: its words, then the pictures
    match &a["prompt"] { Value::String(t) => typed(t), p => typed(&list(p).iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n")) }
}
/// The pictures sent with what a person sent while Claude was working.
fn queued_pictures(m: &Value) -> Vec<String> {
    if queued(m).is_empty() { return vec![] }
    list(&m["attachment"]["inlinedImagePaths"]).iter().filter_map(|p| p.as_str().map(str::to_owned)).collect()
}

const OTHER: &str = "<cross-session-message ";
/// A message from another Claude on this PC: who sent it, and what it says. The same words in what a program printed are not one.
fn heard(m: &Value) -> Option<(String, String)> {
    let (a, c) = (&m["attachment"], &m["message"]["content"]);
    let text = match m["type"].as_str()? {
        "attachment" if a["type"] == "queued_command" => a["prompt"].as_str()?,
        "user" => c.as_str().or_else(|| c.as_array()?.iter().find_map(|b| b["text"].as_str().filter(|t| t.starts_with(OTHER))))?,
        _ => return None,
    };
    let (head, said) = text.strip_prefix(OTHER)?.split_once('>')?;
    let name = head.split_once("from-name=\"").and_then(|r| r.1.split_once('"')).map_or("", |r| r.0);
    Some((name.into(), said.split("</cross-session-message>").next()?.trim().chars().take(MOST_TEXT).collect()))
}

/// A message another chat sent through shellBay: who sent it, and its words without what shellBay put around them.
pub fn letter(text: &str) -> Option<(String, String)> {
    let expanded = super::aal::expand(text);
    let text = expanded.as_deref().unwrap_or(text);
    let (name, rest) = text.trim().strip_prefix("[Message from \"")?.split_once('"')?;
    let name = super::aal::sender(text).unwrap_or(name);
    let (_, body) = rest.split_once("]\n\n")?;
    let body = body.rsplit_once("\n\n[To answer, use shellBay").map_or(body, |b| b.0);
    Some((name.into(), body.trim().chars().take(MOST_TEXT).collect()))
}

/// The log of one chat.
pub fn log_of(agent: Agent, chat: &str, at: &Homes) -> Option<PathBuf> {
    match agent {
        Agent::Copilot => Some(at.copilot.join("session-state").join(chat).join("events.jsonl")).filter(|f| f.is_file()),
        Agent::Claude => at.claudes().flat_map(|c| fs::read_dir(c.join("projects")).into_iter().flatten().flatten()).map(|d| d.path().join(format!("{chat}.jsonl"))).find(|f| f.is_file()),
        Agent::Codex => { let mut out = vec![]; files_under(&at.codex.join("sessions"), &|n| n.ends_with(&format!("{chat}.jsonl")), &mut out); out.pop() }
        _ => None,
    }
}

fn s(v: &Value) -> &str { v.as_str().unwrap_or("") }
fn list(v: &Value) -> &[Value] { v.as_array().map_or(&[], |a| a) }
/// The files a patch changes. It may sit inside other text, where its line ends are written as \n.
/// The files a patch names. A script that makes the patch has a piece of itself in that place, and that is not a name.
pub fn patched(patch: &str) -> Vec<String> { re!(r"\*\*\* (?:Update|Add|Delete) File: (.+?)(?=\\n|\\r|[\r\n]|$)").captures_iter(patch).flatten().map(|m| m[1].trim().to_owned()).filter(|f| !f.contains("${") && !f.contains(['\'', '"', '`'])).collect() }

/// Lines that can hold nothing of use are the largest ones, so they are recognized before being parsed.
fn wanted(agent: Agent, line: &str) -> bool {
    let kinds: &[&str] = match agent {
        Agent::Claude => &["user", "assistant", "ai-title", "custom-title", "attachment"],
        Agent::Codex => &["session_meta", "message", "function_call", "custom_tool_call"],
        Agent::Copilot => &["session.start", "user.message", "assistant.message", "tool.execution_start"],
        _ => &[],
    };
    line.match_indices("\"type\":\"").any(|(i, m)| { let rest = &line[i + m.len()..]; kinds.iter().any(|k| rest.strip_prefix(k).is_some_and(|r| r.starts_with('"'))) })
}

/// What a line says, leaving out command output and file contents. An unknown or broken line says nothing.
pub fn lines_of(agent: Agent, line: &str) -> Vec<Fact> {
    if !wanted(agent, line) { return vec![] }
    let Ok(m) = serde_json::from_str::<Value>(line) else { return vec![] };
    let mut out = Said { at: time(s(&m["timestamp"])), out: vec![] };
    match agent { Agent::Claude => claude(&m, &mut out), Agent::Codex => codex(&m, &mut out), Agent::Copilot => copilot(&m, &mut out), _ => {} }
    out.out
}
struct Said { at: i64, out: Vec<Fact> }
impl Said {
    fn say(&mut self, who: Who, text: &str) {
        if who == Who::You && let Some((from, text)) = letter(text) { let at = self.at; return self.out.push(Fact::Heard { from, text, at }) }
        let text: String = text.trim().chars().take(if who == Who::Ran { MOST_COMMAND } else { MOST_TEXT }).collect();
        if !text.is_empty() { self.out.push(Fact::Said { who, text, at: self.at }) }
    }
    fn cwd(&mut self, v: &Value) { if !s(v).is_empty() { self.out.push(Fact::Cwd(s(v).into())) } }
}

/// Pictures shellBay attached to a message for a chat with no terminal go as their paths, which Claude reads with an @ before them.
/// Each reads as a picture where it was put, as a picture pasted in a terminal does. One dropped from its own folder keeps its place there,
/// and its path has quotes only when it has a space. shellBay writes paths with / and from the drive, which tells them from most typed ones.
fn attached_pictures(text: &str) -> (String, Vec<String>) {
    let (mut out, mut pictures, mut from) = (String::new(), vec![], 0);
    // a command run with ! needs its paths as they are
    if text.starts_with('!') { return (text.to_owned(), pictures) }
    for c in re!(r#"(?:@?"((?:[A-Za-z]:|/)/[^"\n]+?\.(?i:png|jpe?g|gif|webp|bmp)|[^"\n]*[\\/]attached[\\/][^"\n]+\.(?i:png|jpe?g|gif|webp|bmp))"|(?:(?<!\S)|(?=@))@?((?:[A-Za-z]:|/)/[^\s"]+?\.(?i:png|jpe?g|gif|webp|bmp))(?!\.?[\w/\\-]))[^\S\n]*"#).captures_iter(text).flatten() {
        let (whole, path) = (c.get(0).unwrap(), c.get(1).or_else(|| c.get(2)).unwrap());
        out.push_str(&text[from..whole.start()]);
        pictures.push(path.as_str().to_owned());
        out.push_str(&format!("[Image #{}] ", pictures.len()));
        from = whole.end();
    }
    out.push_str(&text[from..]);
    (out.trim().to_owned(), pictures)
}
impl Said {
    fn say_with_pictures(&mut self, text: &str) {
        let (text, pictures) = attached_pictures(text);
        self.say(Who::You, &text);
        let at = self.at;
        for path in pictures { self.out.push(Fact::Picture { path, at }) }
    }
}
fn claude(m: &Value, o: &mut Said) {
    let kind = s(&m["type"]);
    for (k, name, own) in [("ai-title", "aiTitle", false), ("custom-title", "customTitle", true)] { if kind == k && !s(&m[name]).is_empty() { o.out.push(Fact::Title { text: s(&m[name]).into(), own }) } }
    o.say_with_pictures(&queued(m));
    for path in queued_pictures(m) { let at = o.at; o.out.push(Fact::Picture { path, at }) }
    if let Some((from, text)) = heard(m) { let at = o.at; return o.out.push(Fact::Heard { from, text, at }) }
    // Claude says where a pasted picture came from in a line of its own after the message
    if kind == "user" && m["isMeta"] == true {
        let at = o.at;
        for b in list(&m["message"]["content"]) { if let Some(p) = s(&b["text"]).strip_prefix("[Image: source: ").and_then(|t| t.strip_suffix(']')) { o.out.push(Fact::Picture { path: p.into(), at }) } }
    }
    if (kind != "user" && kind != "assistant") || m["isMeta"] == true { return }
    o.cwd(&m["cwd"]);
    if s(&m["entrypoint"]).starts_with("sdk") { o.out.push(Fact::Auto) }
    let content = &m["message"]["content"];
    if kind == "user" {
        if m["isSidechain"] == true { return }
        let text = if !s(content).is_empty() { typed(s(content)) } else { list(content).iter().filter(|b| b["type"] == "text").map(|b| typed(s(&b["text"]))).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n") };
        return o.say_with_pictures(&text);
    }
    for b in list(content) {
        if b["type"] == "text" { o.say(Who::Agent, s(&b["text"])) }
        if b["type"] != "tool_use" { continue }
        let i = &b["input"];
        if b["name"] == "Bash" || b["name"] == "PowerShell" { o.say(Who::Ran, s(&i["command"])) } else { o.say(Who::File, [s(&i["file_path"]), s(&i["notebook_path"])].into_iter().find(|t| !t.is_empty()).unwrap_or("")) }
    }
}
fn codex(m: &Value, o: &mut Said) {
    let p = &m["payload"];
    if m["type"] == "session_meta" {
        o.cwd(&p["cwd"]);
        if p["source"] == "exec" || p["source"].is_object() { o.out.push(Fact::Auto) }
        return;
    }
    match s(&p["type"]) {
        "message" => {
            let texts = list(&p["content"]).iter().map(|c| s(&c["text"]));
            if p["role"] == "user" {
                o.say_with_pictures(&texts.clone().map(typed).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n"));
                let at = o.at;
                for t in texts { if let Ok(Some(c)) = re!(r#"^<image name=\[Image #\d+\] path="([^"]+)">$"#).captures(t) { o.out.push(Fact::Picture { path: c[1].into(), at }) } }
            }
            else if p["role"] == "assistant" { o.say(Who::Agent, &texts.collect::<Vec<_>>().join("\n")) }
        }
        k @ ("custom_tool_call" | "function_call") => {
            let text = [s(&p["input"]), s(&p["arguments"])].into_iter().find(|t| !t.is_empty()).unwrap_or("");
            let files = patched(text);
            if !files.is_empty() { for f in files { o.say(Who::File, &f) } }
            else if k == "custom_tool_call" { o.say(Who::Ran, text) }
            else if let Ok(a) = serde_json::from_str::<Value>(text) {
                let c = if a["command"].is_null() { &a["cmd"] } else { &a["command"] };
                o.say(Who::Ran, &c.as_array().map_or_else(|| s(c).to_owned(), |w| w.iter().map(s).collect::<Vec<_>>().join(" ")));
            }
        }
        _ => {}
    }
}
fn copilot(m: &Value, o: &mut Said) {
    let d = &m["data"];
    match s(&m["type"]) {
        "session.start" => o.cwd(&d["context"]["cwd"]),
        "user.message" => o.say(Who::You, &typed(s(&d["content"]))),
        "assistant.message" => o.say(Who::Agent, s(&d["content"])),
        "tool.execution_start" => {
            let a = &d["arguments"];
            if let Some(t) = a.as_str() { for f in patched(t) { o.say(Who::File, &f) } }
            else if ["powershell", "bash", "shell"].iter().any(|t| s(&d["toolName"]).contains(t)) { o.say(Who::Ran, s(&a["command"])) }
            else { o.say(Who::File, s(&a["path"])) }
        }
        _ => {}
    }
}

#[test]
fn a_picture_from_any_folder_reads_as_a_picture() {
    let of = |t: &str| { let (text, p) = attached_pictures(t); (text, p.join("|")) };
    let is = |t: &str, text: &str, p: &str| assert_eq!(of(t), (text.to_owned(), p.to_owned()), "{t}");
    // as Claude is told: no quotes without a space in the path
    is("leave it \n\n\n@C:/Users/m/Downloads/file.png \ncan you look", "leave it \n\n\n[Image #1] \ncan you look", "C:/Users/m/Downloads/file.png");
    is("@\"C:/Users/m/Pictures/Screenshots/Screenshot 2026-12-29 142716.png\"  still", "[Image #1] still", "C:/Users/m/Pictures/Screenshots/Screenshot 2026-12-29 142716.png");
    // as Codex is told, and two side by side
    is("C:/a/one.PNG and \"C:/b c/two.jpg\"", "[Image #1] and [Image #2]", "C:/a/one.PNG|C:/b c/two.jpg");
    is("@C:/a/1.png@C:/a/2.png", "[Image #1] [Image #2]", "C:/a/1.png|C:/a/2.png");
    is("see @//nas/x/1.png.", "see [Image #1] .", "//nas/x/1.png");
    // these are words
    for t in ["save it to C:\\out\\a.png", "https://x.com/a.png", "file:///C:/x/a.png", "look at ui/logo.png", "@C:/a/b.png.bak", "@C:/a/b.txt", "!copy C:/a.png D:/b.png"] { is(t, t, "") }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn times_are_read() {
        assert_eq!(time("1970-01-02T00:00:01.5Z"), 86_401_500);
        assert_eq!(time("2000-03-01T00:00:00Z"), 951_868_800_000);
        assert_eq!(time("2026-12-16T11:30:00+02:00"), time("2026-12-16T09:30:00Z"));
        assert_eq!(time("soon"), 0);
    }
    #[test]
    fn each_agents_log_is_understood() {
        assert_eq!(patched("*** Add File: '+p+'\n*** Update File: src/+page.svelte\n"), ["src/+page.svelte"]);
        let said = |a, l: &str| lines_of(a, l).into_iter().map(|f| match f { Fact::Said { who, text, .. } => format!("{who:?} {text}"), Fact::Heard { from, text, .. } => format!("{from}: {text}"), Fact::Title { text, own } => format!("title {text} {own}"), Fact::Cwd(c) => format!("in {c}"), Fact::Auto => "auto".into(), Fact::Picture { path, .. } => format!("picture {path}") }).collect::<Vec<_>>();
        assert_eq!(said(Agent::Claude, r#"{"type":"assistant","cwd":"C:\\a","message":{"content":[{"type":"text","text":" Done "},{"type":"tool_use","name":"Bash","input":{"command":"npm test"}},{"type":"tool_use","name":"Edit","input":{"file_path":"C:\\a\\b.ts"}}]}}"#), ["in C:\\a", "Agent Done", "Ran npm test", "File C:\\a\\b.ts"]);
        assert_eq!(said(Agent::Claude, r#"{"type":"user","entrypoint":"sdk-ts","message":{"content":"<command-name>x"}}"#), ["auto"]);
        assert_eq!(said(Agent::Claude, r#"{"type":"custom-title","customTitle":"Mine"}"#), ["title Mine true"]);
        assert_eq!(said(Agent::Codex, r#"{"type":"response_item","payload":{"type":"function_call","arguments":"{\"command\":[\"git\",\"status\"]}"}}"#), ["Ran git status"]);
        assert_eq!(said(Agent::Codex, r#"{"type":"response_item","payload":{"type":"custom_tool_call","input":"*** Begin Patch\n*** Update File: src/a.ts\n@@"}}"#), ["File src/a.ts"]);
        assert_eq!(said(Agent::Copilot, r#"{"type":"tool.execution_start","data":{"toolName":"view","arguments":{"path":"C:\\x.md"}}}"#), ["File C:\\x.md"]);
        let other = r#"<cross-session-message from=\"uds:x\" from-name=\"The painter\" from-mode=\"prompting\">\nWhich build?\n</cross-session-message>"#;
        assert_eq!(said(Agent::Claude, &format!(r#"{{"type":"user","message":{{"content":"{other}"}}}}"#)), ["The painter: Which build?"]);
        assert_eq!(said(Agent::Claude, &format!(r#"{{"type":"attachment","attachment":{{"type":"queued_command","commandMode":"prompt","prompt":"{other}"}}}}"#)), ["The painter: Which build?"]);
        assert!(said(Agent::Claude, &format!(r#"{{"type":"user","message":{{"content":[{{"type":"tool_result","content":"{other}"}}]}}}}"#)).is_empty());
        assert!(said(Agent::Codex, "broken \"type\":\"message\"").is_empty());
        // a message another chat sent through shellBay reads as from it, for either agent, without what shellBay put around it
        let letter = r#"[Message from \"Reviewer\", a Codex chat in shellBay, working in M:\\x]\n\nRead LOOP.md\n\n[To answer, use shellBay's send_message tool with to: \"Reviewer\".]"#;
        assert_eq!(said(Agent::Claude, &format!(r#"{{"type":"user","message":{{"content":"{letter}"}}}}"#)), ["Reviewer: Read LOOP.md"]);
        assert_eq!(said(Agent::Codex, &format!(r#"{{"type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"{letter}"}}]}}}}"#)), ["Reviewer: Read LOOP.md"]);
        // sent while it worked, with pictures: its words and its pictures, as for any message
        let queued = r#"{"type":"attachment","timestamp":"2026-12-22T16:47:56.485Z","attachment":{"type":"queued_command","commandMode":"prompt","prompt":[{"type":"text","text":"[Image #106]  see this texture\n\n[Image #107]  ours is random"},{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"x"}}],"inlinedImagePaths":["C:\\a\\1.png","C:\\a\\2.png"]}}"#;
        let facts = lines_of(Agent::Claude, queued);
        assert!(facts.iter().any(|f| matches!(f, Fact::Said { who: Who::You, text, .. } if text.contains("see this texture") && text.contains("ours is random"))), "its words");
        assert_eq!(facts.iter().filter_map(|f| match f { Fact::Picture { path, .. } => Some(path.as_str()), _ => None }).collect::<Vec<_>>(), ["C:\\a\\1.png", "C:\\a\\2.png"], "its pictures");
        // a picture shellBay attached to a message for a chat with no terminal goes as its path: it reads as a picture, in its place
        let pasted = r#"{"type":"user","message":{"role":"user","content":"@\"C:/Users/s/AppData/Local/shellBay data/attached/17-image.png\"  it paints over the background"}}"#;
        let facts = lines_of(Agent::Claude, pasted);
        assert!(facts.iter().any(|f| matches!(f, Fact::Said { who: Who::You, text, .. } if text == "[Image #1] it paints over the background")), "its words, with the picture's tag: {facts:?}");
        assert_eq!(facts.iter().filter_map(|f| match f { Fact::Picture { path, .. } => Some(path.as_str()), _ => None }).collect::<Vec<_>>(), ["C:/Users/s/AppData/Local/shellBay data/attached/17-image.png"]);
        let codex = r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"\"C:/Users/s/AppData/Local/shellBay data/attached/18-image.png\" and this"}]}}"#;
        assert!(lines_of(Agent::Codex, codex).iter().any(|f| matches!(f, Fact::Picture { path, .. } if path.ends_with("18-image.png"))), "for Codex too");
        // the same, sent while Claude worked: still a picture, not its path
        let mid = r#"{"type":"attachment","attachment":{"type":"queued_command","commandMode":"prompt","prompt":"@\"C:/Users/s/AppData/Local/shellBay data/attached/19-image.png\"  and why"}}"#;
        let facts = lines_of(Agent::Claude, mid);
        assert!(facts.iter().any(|f| matches!(f, Fact::Said { who: Who::You, text, .. } if text == "[Image #1] and why")), "its words, with the picture's tag: {facts:?}");
        assert_eq!(facts.iter().filter_map(|f| match f { Fact::Picture { path, .. } => Some(path.as_str()), _ => None }).collect::<Vec<_>>(), ["C:/Users/s/AppData/Local/shellBay data/attached/19-image.png"]);
        // pictures that were sent, as each agent writes them down
        // Claude puts what was pasted between tags
        assert_eq!(said(Agent::Claude, r#"{"type":"user","message":{"content":"\n\n<pasted_content id=\"3aa0\">\nOne wrong call\n\nInsomnia\n</pasted_content id=\"3aa0\">\n"}}"#), ["You One wrong call\n\nInsomnia"]);
        assert_eq!(said(Agent::Claude, r#"{"type":"user","message":{"content":"look at this\n<pasted_content id=\"a1\">\nthe block\n</pasted_content id=\"a1\">\nand say"}}"#), ["You look at this\nthe block\nand say"]);
        assert_eq!(said(Agent::Claude, r#"{"type":"user","isMeta":true,"message":{"content":[{"type":"text","text":"[Image: source: C:\\p\\1.png]"},{"type":"text","text":"[Image: source: C:\\p\\2.png]"}]}}"#), ["picture C:\\p\\1.png", "picture C:\\p\\2.png"]);
        assert_eq!(said(Agent::Codex, r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<image name=[Image #1] path=\"C:\\t\\a.png\">"},{"type":"input_image","image_url":"data:x"},{"type":"input_text","text":"</image>"},{"type":"input_text","text":"[Image #1] what is it"}]}}"#), ["You what is it", "picture C:\\t\\a.png"]);
    }
}
