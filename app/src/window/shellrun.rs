//! A command typed in a chat after "!", as in Claude Code's shell mode: it runs with PowerShell in the chat's folder, and what it prints shows in the chat and goes to the agent with the next message.
use crate::base::win;
use serde_json::{json, Value};
use std::{collections::HashMap, os::windows::process::CommandExt, process::{Command, Stdio}, sync::{LazyLock, Mutex}};

/// What is kept of what one prints, in characters: the end, where the answer usually is.
const MOST: usize = 100_000;
/// The commands that still run, by the key the window gave each, with their process.
static RUNNING: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(Default::default);

/// The end of a long text, saying that the start was cut.
pub fn ending(text: &str, most: usize) -> String {
    let n = text.chars().count();
    if n <= most { return text.to_owned() }
    format!("…\n{}", text.chars().skip(n - most).collect::<String>())
}

/// Runs one, and answers when it ends with what it printed and its exit code.
pub fn run(key: &str, cwd: &str, command: &str) -> Result<Value, String> {
    let mut c = Command::new(crate::keeper::shell::powershell());
    // what it prints comes as UTF-8, whatever the console's code page, and without the colors PowerShell 7 gives errors
    c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; if ($PSStyle) {{ $PSStyle.OutputRendering='PlainText' }}; {command}")])
        .current_dir(cwd).env("NO_COLOR", "1").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).creation_flags(0x0800_0000);
    let child = c.spawn().map_err(|e| format!("PowerShell did not start: {e}"))?;
    RUNNING.lock().unwrap().insert(key.to_owned(), child.id());
    let out = child.wait_with_output();
    RUNNING.lock().unwrap().remove(key);
    let out = out.map_err(|e| e.to_string())?;
    let mut text = String::from_utf8_lossy(&out.stdout).trim_end().to_owned();
    let err = String::from_utf8_lossy(&out.stderr);
    if !err.trim().is_empty() { if !text.is_empty() { text.push('\n') } text.push_str(err.trim_end()) }
    Ok(json!({ "out": ending(&text, MOST), "code": out.status.code() }))
}

/// Stops one that still runs, with what it started.
pub fn stop(key: &str) -> bool {
    let Some(pid) = RUNNING.lock().unwrap().get(key).copied() else { return false };
    win::end_tree(pid);
    true
}

#[test]
fn a_command_runs_in_its_folder_and_says_what_it_printed() {
    // a folder of its own: Windows can give the temp folder by its short name, and PowerShell says its long one
    let dir = std::env::temp_dir().join(format!("shellbay-run-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let r = run("t1", &dir.display().to_string(), "Write-Output (Get-Location).Path; Write-Error 'oops' 2>&1; exit 3").unwrap();
    let _ = std::fs::remove_dir(&dir);
    assert_eq!(r["code"], 3);
    let out = r["out"].as_str().unwrap();
    assert!(out.contains(&format!("shellbay-run-{}", std::process::id())), "{out}");
    assert!(out.contains("oops"), "{out}");
    assert!(!out.contains('\u{1b}'), "no color codes: {out}");
    assert_eq!(ending("abcdef", 3), "…\ndef");
}
