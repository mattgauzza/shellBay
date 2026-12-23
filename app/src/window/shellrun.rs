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
    // what it prints comes as UTF-8, whatever the console's code page
    c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; {command}")])
        .current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).creation_flags(0x0800_0000);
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
    let dir = std::env::temp_dir();
    let r = run("t1", &dir.display().to_string(), "Write-Output (Get-Location).Path; Write-Error 'oops' 2>&1; exit 3").unwrap();
    assert_eq!(r["code"], 3);
    let out = r["out"].as_str().unwrap();
    assert!(out.to_lowercase().contains(&dir.display().to_string().trim_end_matches('\\').to_lowercase()), "{out}");
    assert!(out.contains("oops"), "{out}");
    assert_eq!(ending("abcdef", 3), "…\ndef");
}
