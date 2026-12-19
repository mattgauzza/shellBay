//! Putting back what an agent changed in a file. Only when the file still holds exactly that change, so nothing written since is lost.
use serde_json::Value;
use std::{fs, path::Path};

const CHANGED: &str = "This change cannot be undone, because the file changed since.";

/// Undoes one change, as the chat page shows it: Claude's edits, a file it wrote for the first time, or the part of a Codex patch for this file.
pub fn undo(file: &Path, change: &Value) -> Result<(), String> {
    let text = fs::read_to_string(file).map_err(|_| format!("{} is not there anymore.", name(file)))?;
    // a file that did not exist before goes away again
    if change["created"] == true || change["kind"] == "add" {
        let made = match change["whole"].as_str() { Some(w) => w.to_owned(), None => added(change["patch"].as_str().unwrap_or("")) };
        if lf(&text).trim_end() != lf(&made).trim_end() { return Err(CHANGED.into()) }
        return fs::remove_file(file).map_err(|e| format!("{} could not be deleted: {e}", name(file)));
    }
    let pairs: Vec<(String, String, bool, bool)> = if let Some(l) = change["edits"].as_array() {
        l.iter().map(|e| (e["old"].as_str().unwrap_or("").to_owned(), e["new"].as_str().unwrap_or("").to_owned(), e["all"] == true, false)).collect()
    } else if change["kind"] == "update" {
        hunks(change["patch"].as_str().unwrap_or("")).into_iter().map(|(o, n)| (o, n, false, true)).collect()
    } else if change["kind"] == "delete" {
        return Err("The file was deleted, and what was in it is not in the chat.".into());
    } else { return Err("What was in this file before is not in the chat, so it cannot be put back.".into()) };
    if pairs.is_empty() { return Err("There is nothing to undo in this change.".into()) }
    let crlf = text.contains("\r\n");
    let mut now = lf(&text);
    // the last one first, since a later edit can be inside an earlier one
    for (old, new, all, lines) in pairs.iter().rev() {
        let (old, new) = (lf(old), lf(new));
        if new.is_empty() { return Err("This change only took text out, so where it was cannot be found.".into()) }
        let at = if *lines { line_matches(&now, &new) } else { now.match_indices(&new).map(|(i, _)| i).collect() };
        if at.is_empty() || (!all && at.len() > 1) { return Err(CHANGED.into()) }
        for i in at.into_iter().rev() { now.replace_range(i..i + new.len(), &old) }
    }
    fs::write(file, if crlf { now.replace('\n', "\r\n") } else { now }).map_err(|e| format!("{} could not be saved: {e}", name(file)))
}

fn name(file: &Path) -> String { file.file_name().map_or_else(|| file.display().to_string(), |n| n.to_string_lossy().into_owned()) }
fn lf(t: &str) -> String { t.replace("\r\n", "\n") }
/// The lines a patch adds to a new file.
fn added(patch: &str) -> String { patch.lines().filter_map(|l| l.strip_prefix('+')).map(|l| format!("{l}\n")).collect() }

/// Each part of a patch, as the lines it had before and the lines it has now.
fn hunks(patch: &str) -> Vec<(String, String)> {
    let mut out: Vec<(Vec<&str>, Vec<&str>)> = vec![];
    for l in patch.lines() {
        if l.starts_with("@@") || out.is_empty() { out.push((vec![], vec![])); if l.starts_with("@@") { continue } }
        if l.starts_with("*** ") { continue } // the end of the file, or where it moved
        let h = out.last_mut().unwrap();
        match l.split_at_checked(1) {
            Some(("-", r)) => h.0.push(r),
            Some(("+", r)) => h.1.push(r),
            Some((" ", r)) => { h.0.push(r); h.1.push(r) }
            _ => { h.0.push(""); h.1.push("") } // an empty line
        }
    }
    out.into_iter().filter(|(o, n)| o != n).map(|(o, n)| (o.join("\n"), n.join("\n"))).collect()
}

/// Where these whole lines are in the text.
fn line_matches(text: &str, lines: &str) -> Vec<usize> {
    text.match_indices(lines).map(|(i, _)| i).filter(|&i| (i == 0 || text.as_bytes()[i - 1] == b'\n') && text[i + lines.len()..].chars().next().is_none_or(|c| c == '\n')).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_change_is_undone_only_while_the_file_still_holds_it() {
        let d = std::env::temp_dir().join(format!("shellbay-undo-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let f = d.join("a.ts");
        // Claude's edit, in a file with Windows line ends
        fs::write(&f, "let a = 2\r\nlet b = 3\r\n").unwrap();
        let edit = json!({ "edits": [{ "old": "let a = 1\nlet b", "new": "let a = 2\nlet b", "all": false }] });
        undo(&f, &edit).unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "let a = 1\r\nlet b = 3\r\n");
        assert_eq!(undo(&f, &edit).unwrap_err(), CHANGED, "twice is once too many");
        // a part of a Codex patch, matched by whole lines
        fs::write(&f, "one\ntwo new\nthree\n").unwrap();
        let patch = json!({ "kind": "update", "patch": "@@\n one\n-two\n+two new\n three\n" });
        undo(&f, &patch).unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "one\ntwo\nthree\n");
        // a file it made goes away, unless it was changed since
        let n = d.join("new.md");
        fs::write(&n, "# New\nmore\n").unwrap();
        assert_eq!(undo(&n, &json!({ "whole": "# New\n", "created": true })).unwrap_err(), CHANGED);
        undo(&n, &json!({ "kind": "add", "patch": "+# New\n+more\n" })).unwrap();
        assert!(!n.exists());
        assert!(undo(&f, &json!({ "whole": "x" })).is_err(), "what was there before an overwrite is not known");
        fs::remove_dir_all(&d).unwrap();
    }
}
