use crate::re;
use serde_json::Value;
use std::{fs::File, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}};

/// What the person asked for, or nothing when a tool or the agent itself wrote it.
/// What the person typed, without where they put each picture.
pub fn typed(text: &str) -> String { re!(r"\s*\[Image #\d+\]\s*").replace_all(&typed_with_pictures(text), " ").trim().to_owned() }
/// What the person typed, with "[Image #1]" where they put each picture, for reading it the way it was written.
pub fn typed_with_pictures(text: &str) -> String {
    // Claude puts what was pasted between tags, and it was still typed by the person
    let text = re!(r#"(?s)\n?<pasted_content id="([^"]*)">\n?(.*?)\n?</pasted_content id="[^"]*">\n?"#).replace_all(text, "\n$2\n");
    // a command or skill the person ran is written down in tags
    if let Ok(Some(c)) = re!(r"(?s)<command-name>(/[^<]*)</command-name>").captures(text.as_ref()) {
        let args = re!(r"(?s)<command-args>(.*?)</command-args>").captures(text.as_ref()).ok().flatten().map_or(String::new(), |a| a[1].trim().to_owned());
        return format!("{} {args}", c[1].trim()).trim().to_owned();
    }
    // a command run in Claude's shell mode was typed after a !
    let text = re!(r"(?s)^\s*<bash-input>(.*)</bash-input>\s*$").replace(&text, "!$1");
    // commands shellBay ran for the person came ahead of their words, which are what they asked
    let text = re!(r"(?s)^(?:\s*<bash-input>.*?</bash-input>\s*(?:<bash-stdout>.*?</bash-stdout>)?\s*(?:<bash-stderr>.*?</bash-stderr>)?)+\s*(?=\S)").replace(&text, "");
    let t = text.trim().to_owned();
    if ["<", "[SYSTEM ", "[Request interrupted by user", "# AGENTS.md", "This session is being continued from a previous conversation"].iter().any(|p| t.starts_with(p)) { String::new() } else { t }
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn what_claude_writes_when_stopped_was_not_said_by_the_person() {
        assert_eq!(typed("[Request interrupted by user]"), "");
        assert_eq!(typed("[Request interrupted by user for tool use]"), "");
        assert_eq!(typed("[Request] the tax is wrong"), "[Request] the tax is wrong");
    }
    #[test]
    fn where_a_picture_was_put_is_kept_for_reading() {
        assert_eq!(typed_with_pictures("is this ok [Image #1] and this [Image #2]"), "is this ok [Image #1] and this [Image #2]");
        assert_eq!(typed("is this ok [Image #1] and this [Image #2]"), "is this ok and this");
        assert_eq!(typed_with_pictures("[Request interrupted by user]"), "");
    }
    #[test]
    fn a_skill_the_person_ran_is_what_they_typed() {
        assert_eq!(typed("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the cart</command-args>"), "/review the cart");
        assert_eq!(typed("<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>"), "/clear");
        assert_eq!(typed("<local-command-stdout>done</local-command-stdout>"), "");
    }
}

#[test]
fn commands_that_came_with_a_message_are_not_its_words() {
    assert_eq!(typed("<bash-input>npm test</bash-input>\n<bash-stdout>1 failed</bash-stdout>\n\nfix that"), "fix that");
    assert_eq!(typed("<bash-input>npm test</bash-input>"), "!npm test", "one alone is the command");
}
