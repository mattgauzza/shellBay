//! The tools an agent is connected to (MCP servers), as the agent itself lists them for a folder.
use crate::{base::{home::NO_WINDOW, types::Agent, win::end_tree}, re};
use serde::Serialize;
use serde_json::Value;
use std::{env, io::Read, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Command, Stdio}, time::{Duration, Instant}};

#[derive(Serialize, Debug, PartialEq)]
pub struct Tool {
    pub name: String,
    /// The address or program it reaches.
    pub to: String,
    /// "on", "sign-in", "failed" or "off". "Set" is set up, when the agent does not check that it connects.
    pub state: &'static str,
    /// What the agent said about it.
    pub note: String,
}

const WAIT: Duration = Duration::from_secs(60);

pub fn tools(agent: Agent, cwd: &Path, account: Option<&Path>) -> Result<Vec<Tool>, String> {
    match agent {
        Agent::Claude => Ok(claude_said(&run("claude", &["mcp", "list"], cwd, account)?)),
        Agent::Codex => codex_said(&run("codex", &["mcp", "list", "--json"], cwd, None)?),
        _ => Err("shellBay can list connected tools for Claude and Codex.".into()),
    }
}

/// The agent's program from PATH only, since the folder could hold one of the same name.
fn program(name: &str) -> Option<PathBuf> {
    env::split_paths(&env::var_os("PATH")?).filter(|d| d.is_absolute()).flat_map(|d| ["exe", "cmd"].map(|e| d.join(format!("{name}.{e}")))).find(|f| f.is_file())
}
fn run(name: &str, args: &[&str], cwd: &Path, account: Option<&Path>) -> Result<String, String> {
    let p = program(name).ok_or(format!("{name} was not found."))?;
    let mut c = if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd")) { let mut c = Command::new("cmd"); c.arg("/d").arg("/c").arg(&p); c } else { Command::new(&p) };
    c.args(args).current_dir(cwd).env("NoDefaultCurrentDirectoryInExePath", "1").env_remove("CLAUDECODE").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).creation_flags(NO_WINDOW);
    if let Some(a) = account { c.env("CLAUDE_CONFIG_DIR", a); }
    let mut child = c.spawn().map_err(|e| format!("{name} could not be started: {e}"))?;
    let mut out = child.stdout.take().unwrap();
    // read while it runs, so a long list does not fill the pipe and stop it
    let reading = std::thread::spawn(move || { let mut t = String::new(); let _ = out.read_to_string(&mut t); t });
    let until = Instant::now() + WAIT;
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if Instant::now() > until { end_tree(child.id()); return Err(format!("{name} took longer than a minute to check its tools.")) }
        std::thread::sleep(Duration::from_millis(100));
    }
    reading.join().map_err(|_| "What it printed could not be read.".to_owned())
}

/// "name: address - ✔ Connected", one tool to a line.
fn claude_said(text: &str) -> Vec<Tool> {
    text.lines().filter_map(|l| {
        let c = re!(r"^(.+?): (.+) - ([✔✓✘✗!⚠])\s*(.*)$").captures(l.trim()).ok()??;
        let state = match &c[3] { "✔" | "✓" => "on", "!" | "⚠" if c[4].to_lowercase().contains("auth") => "sign-in", "!" | "⚠" => "failed", _ => "failed" };
        Some(Tool { name: c[1].trim().to_owned(), to: c[2].trim().to_owned(), state, note: c[4].trim().to_owned() })
    }).collect()
}

/// Codex lists what is set up and whether it is signed in, but does not connect to check.
fn codex_said(text: &str) -> Result<Vec<Tool>, String> {
    let l: Vec<Value> = serde_json::from_str(text.trim()).map_err(|_| "Codex did not list its tools.".to_owned())?;
    Ok(l.iter().map(|t| {
        let tr = &t["transport"];
        let to = tr["url"].as_str().map(str::to_owned).unwrap_or_else(|| [tr["command"].as_str().unwrap_or("")].into_iter().chain(tr["args"].as_array().into_iter().flatten().filter_map(Value::as_str)).collect::<Vec<_>>().join(" "));
        let (state, note) = if t["enabled"] == false { ("off", t["disabled_reason"].as_str().unwrap_or("Turned off").to_owned()) } else if t["auth_status"] == "not_logged_in" { ("sign-in", "Needs sign-in".to_owned()) } else { ("set", "Set up".to_owned()) };
        Tool { name: t["name"].as_str().unwrap_or("").to_owned(), to, state, note }
    }).collect())
}

#[test]
fn each_agents_list_of_tools_is_read() {
    let c = claude_said("Checking MCP server health…\n\nclaude.ai Gmail: https://gmail.example/mcp - ✔ Connected\nclaude.ai Slack: https://mcp.slack.com/mcp - ! Needs authentication\nlocal: node C:\\x\\a.mjs - ✘ Failed to connect\n");
    assert_eq!(c.iter().map(|t| (t.name.as_str(), t.state)).collect::<Vec<_>>(), [("claude.ai Gmail", "on"), ("claude.ai Slack", "sign-in"), ("local", "failed")]);
    assert_eq!(c[2].to, "node C:\\x\\a.mjs");
    let x = codex_said(r#"[{"name":"a","enabled":true,"transport":{"type":"stdio","command":"node","args":["b.mjs"]},"auth_status":"unsupported"},{"name":"e","enabled":true,"transport":{"url":"https://e.example/mcp"},"auth_status":"not_logged_in"},{"name":"off","enabled":false,"disabled_reason":null,"transport":{}}]"#).unwrap();
    assert_eq!(x.iter().map(|t| (t.name.as_str(), t.to.as_str(), t.state)).collect::<Vec<_>>(), [("a", "node b.mjs", "set"), ("e", "https://e.example/mcp", "sign-in"), ("off", "", "off")]);
}
