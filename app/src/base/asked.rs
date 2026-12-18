use crate::re;
use serde_json::Value;
use std::{fs::File, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}};

/// What the person asked for, or nothing when a tool or the agent itself wrote it.
pub fn typed(text: &str) -> String {
    // Claude puts what was pasted between tags, and it was still typed by the person
    let text = re!(r#"(?s)\n?<pasted_content id="([^"]*)">\n?(.*?)\n?</pasted_content id="[^"]*">\n?"#).replace_all(text, "\n$2\n");
    // a command run in Claude's shell mode was typed after a !
    let text = re!(r"(?s)^\s*<bash-input>(.*)</bash-input>\s*$").replace(&text, "!$1");
    let t = re!(r"\s*\[Image #\d+\]\s*").replace_all(&text, " ").trim().to_owned();
    if ["<", "[SYSTEM ", "# AGENTS.md", "This session is being continued from a previous conversation"].iter().any(|p| t.starts_with(p)) { String::new() } else { t }
}
/// The same, short enough to show.
pub fn request(text: &str) -> String { typed(text).chars().take(4000).collect() }

/// Every file under a folder that the test accepts.
pub fn files_under(dir: &Path, want: &dyn Fn(&str) -> bool, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        match e.file_type() {
            Ok(t) if t.is_dir() => files_under(&e.path(), want, out),
            Ok(t) if t.is_file() && want(&e.file_name().to_string_lossy()) => out.push(e.path()),
            _ => {}
        }
    }
}

/// Codex does not report requests, but writes them to its log.
pub fn codex_asked(chat: &str, home: &Path) -> Option<String> {
    let mut found = vec![];
    files_under(&home.join("sessions"), &|n| n.ends_with(&format!("{chat}.jsonl")), &mut found);
    let mut f = File::open(found.first()?).ok()?;
    let size = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(size.saturating_sub(4 << 20))).ok()?;
    let mut b = vec![];
    f.read_to_end(&mut b).ok()?;
    b.rsplit(|c| *c == b'\n').find_map(|l| {
        let m: Value = serde_json::from_slice(l).ok()?;
        let p = &m["payload"];
        let text = if p["type"] == "user_message" { p["message"].as_str() } else if p["type"] == "message" && p["role"] == "user" { p["content"].as_array()?.iter().rev().find_map(|c| c["text"].as_str()) } else { None };
        text.map(request).filter(|t| !t.is_empty())
    })
}
