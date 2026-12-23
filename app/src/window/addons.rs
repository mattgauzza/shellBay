//! shellBay's sister apps, offered to the agents it runs: Empirical, a memory across chats, and gauzzaDocs, documents an agent edits with you.
//! Each one installs itself into Claude Code and Codex with its own command line. shellBay only asks it to.
use serde_json::{json, Value};
use std::{os::windows::process::CommandExt, path::Path, process::{Command, Stdio}};

const NO_WINDOW: u32 = 0x0800_0000;
/// The agents shellBay runs that these go into.
const AGENTS: [&str; 2] = ["claude", "codex"];

/// Which agents `gdocs agents list` says have the gauzzaDocs skill.
fn gdocs_has(list: &str) -> Vec<String> {
    list.lines().filter(|l| l.trim_start().starts_with('✓') && l.contains("skill installed")).filter_map(|l| l.split_whitespace().nth(1)).filter(|a| AGENTS.contains(a)).map(str::to_owned).collect()
}

/// Which agents Empirical went into: its installer leaves its name in each one's settings, hooks or instructions.
fn empirical_has(claude: &Path, codex: &Path) -> Vec<String> {
    let mentions = |files: &[std::path::PathBuf]| files.iter().any(|f| std::fs::read_to_string(f).is_ok_and(|t| t.to_lowercase().contains("empirical")));
    let mut out = vec![];
    if mentions(&[claude.join("settings.json"), claude.join("CLAUDE.md")]) || claude.join("skills").join("empirical-memory").is_dir() { out.push("claude".to_owned()) }
    if mentions(&[codex.join("hooks.json"), codex.join("AGENTS.md"), codex.join("config.toml")]) { out.push("codex".to_owned()) }
    out
}

fn run(program: &str, args: &[&str]) -> Option<String> {
    let o = Command::new("cmd").arg("/c").arg(program).args(args).stdin(Stdio::null()).creation_flags(NO_WINDOW).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}
fn on_path(program: &str) -> bool { Command::new("where.exe").arg(program).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(NO_WINDOW).status().is_ok_and(|s| s.success()) }

/// Each one: whether it is on this PC, and which of the agents have it.
pub fn list() -> Value {
    let home = std::env::var("USERPROFILE").map(std::path::PathBuf::from).unwrap_or_default();
    let claude = std::env::var("CLAUDE_CONFIG_DIR").map(Into::into).unwrap_or_else(|_| home.join(".claude"));
    let codex = std::env::var("CODEX_HOME").map(Into::into).unwrap_or_else(|_| home.join(".codex"));
    let (empirical, gdocs) = (on_path("empirical"), on_path("gdocs"));
    json!([
        { "id": "empirical", "there": empirical, "agents": if empirical { empirical_has(&claude, &codex) } else { vec![] } },
        { "id": "gauzzadocs", "there": gdocs, "agents": if gdocs { run("gdocs", &["agents", "list"]).map(|l| gdocs_has(&l)).unwrap_or_default() } else { vec![] } },
    ])
}

/// Puts one into Claude Code and Codex. New chats have it.
pub fn install(id: &str) -> Result<Value, String> {
    let (program, args): (&str, &[&str]) = match id {
        "empirical" => ("empirical", &["plugin", "install", "all"]),
        "gauzzadocs" => ("gdocs", &["agents", "install", "claude", "codex"]),
        _ => return Err("shellBay does not know that one".into()),
    };
    let o = Command::new("cmd").arg("/c").arg(program).args(args).stdin(Stdio::null()).creation_flags(NO_WINDOW).output().map_err(|e| e.to_string())?;
    if !o.status.success() { return Err(format!("It did not install: {}", String::from_utf8_lossy(&o.stderr).trim().lines().last().unwrap_or("no reason given"))) }
    Ok(list())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn what_gdocs_lists_says_which_agents_have_it() {
        let l = "✓ claude   Claude Code          skill installed\n✗ codex    Codex                not installed\n✓ gemini   Gemini CLI           skill installed\n\nInstall with: gdocs agents install";
        assert_eq!(gdocs_has(l), ["claude"]);
    }
    #[test]
    fn empirical_is_known_by_what_it_left_in_each_agent() {
        let at = std::env::temp_dir().join(format!("shellbay-addons-{}", std::process::id()));
        let (claude, codex) = (at.join("c"), at.join("x"));
        std::fs::create_dir_all(&claude).unwrap(); std::fs::create_dir_all(&codex).unwrap();
        assert!(empirical_has(&claude, &codex).is_empty());
        std::fs::write(claude.join("settings.json"), r#"{"hooks":{"SessionStart":[{"command":"empirical hook session-start"}]}}"#).unwrap();
        std::fs::write(codex.join("hooks.json"), "{}").unwrap();
        assert_eq!(empirical_has(&claude, &codex), ["claude"]);
        std::fs::write(codex.join("AGENTS.md"), "## Persistent memory: Empirical").unwrap();
        assert_eq!(empirical_has(&claude, &codex), ["claude", "codex"]);
        let _ = std::fs::remove_dir_all(&at);
    }
}
