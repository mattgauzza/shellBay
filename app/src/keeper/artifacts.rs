//! Artifacts for every agent shellBay runs: an HTML page shown in shellBay's own browser, and published to claude.ai on request.
//! Claude Code keeps its artifact tools out of the scripted mode shellBay runs chats in, so a publish is done by real interactive
//! Claude Code, hidden in a terminal of its own, which is a place they are offered.
use super::{launch::fresh_env, pty::Pty, shell::powershell};
use crate::{base::types::Size, re};
use serde_json::json;
use std::{path::{Path, PathBuf}, sync::{Arc, Mutex}, time::{Duration, Instant}};

/// The tools the hidden Claude Code may use: the artifact tools, finding them, and writing the link down.
const TOOLS: &str = "mcp__claude-artifacts__publish_files,mcp__claude-artifacts__publish_version,mcp__claude-artifacts__get_artifact,mcp__claude-artifacts__list_types,mcp__claude-artifacts__create_from_type,mcp__claude-artifacts__list_files,mcp__claude-artifacts__read_file,ToolSearch,Write";
/// How long a publish may take before shellBay stops it.
const MOST: Duration = Duration::from_secs(150);

/// The file a chat names, made whole against its folder. Only an HTML file inside the chat's folder.
pub fn inside(folder: &Path, path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path.trim());
    let whole = if p.is_absolute() { p.to_path_buf() } else { folder.join(p) };
    if !whole.extension().is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")) {
        return Err("Only an HTML file can be an artifact: make the page as one .html file in this chat's artifacts folder.".into())
    }
    let real = whole.canonicalize().map_err(|_| format!("There is no file at {}.", whole.display()))?;
    let own = folder.canonicalize().map_err(|_| "This chat's folder isn't there.".to_string())?;
    if !real.starts_with(&own) { return Err("That file is outside this chat's folder. Make it in this chat's artifacts folder.".into()) }
    Ok(real)
}

/// Publishes one HTML file with program (claude, or a pretend one in tests) and gives the artifact's link. The page is copied to a
/// folder of the publish's own, where Claude Code runs, so it needs no folder of the person's beyond it.
pub fn publish_with(program: &str, file: &Path, title: &str, address: Option<&str>) -> Result<String, String> {
    let id: String = crate::base::text::random(6).iter().map(|b| format!("{b:02x}")).collect();
    let dir = std::env::temp_dir().join(format!("shellbay-publish-{id}"));
    let r = (|| {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let name = file.file_name().ok_or("That isn't a file.")?.to_string_lossy().into_owned();
        std::fs::copy(file, dir.join(&name)).map_err(|e| format!("shellBay couldn't copy the page: {e}"))?;
        let (link, request, settings) = (dir.join("link.txt"), dir.join("request.txt"), dir.join("settings.json"));
        std::fs::write(&settings, json!({ "disableAllHooks": true }).to_string()).map_err(|e| e.to_string())?;
        let what = match address { Some(a) => format!("as a new version of the artifact at {a}"), None => "as a new artifact".into() };
        std::fs::write(&request, format!("Publish the page {name} in this folder to claude.ai with the claude-artifacts tools, {what}, titled \"{title}\". Then write only the artifact's claude.ai link, nothing else, into the file link.txt in this folder. Do nothing else: don't change the page and don't ask questions.\n")).map_err(|e| e.to_string())?;
        let args = json!(["--model", "haiku", "--allowedTools", TOOLS, "--settings", settings.display().to_string(), "--", "Do what the file request.txt in this folder asks."]);
        let mut env = fresh_env();
        for (k, v) in [("SHELLBAY_ARGS", args.to_string()), ("SHELLBAY_PUBLISHER_PROGRAM", program.to_owned()), ("SHELLBAY_PUBLISH_REQUEST", request.display().to_string()), ("SHELLBAY_PUBLISH_LINK", link.display().to_string())] { env.insert(k.into(), v); }
        let script = "[string[]]$a = ConvertFrom-Json $env:SHELLBAY_ARGS; & $env:SHELLBAY_PUBLISHER_PROGRAM @a; exit $LASTEXITCODE".to_string();
        let (screen, ended): (Arc<Mutex<(String, usize)>>, Arc<Mutex<bool>>) = Default::default();
        let (s2, e2) = (screen.clone(), ended.clone());
        let pty = Pty::start(&powershell(), &["-NoLogo".into(), "-NoProfile".into(), "-Command".into(), script], &dir.display().to_string(), &env, Size { cols: 160, rows: 40 },
            move |t| { let mut s = s2.lock().unwrap(); s.1 += t.len(); s.0.push_str(&t); let cut = s.0.len().saturating_sub(8000); if cut > 0 { let at = s.0.ceil_char_boundary(cut); s.0.drain(..at); } },
            move |_| *e2.lock().unwrap() = true).map_err(|e| format!("shellBay couldn't start Claude Code: {e}"))?;
        let (start, mut trusted) = (Instant::now(), false);
        let got = loop {
            let done = *ended.lock().unwrap();
            if let Some(l) = std::fs::read_to_string(&link).ok().map(|l| l.trim().to_owned()).filter(|l| l.starts_with("https://claude.ai/")) { break Ok(l) }
            let (text, n) = { let mut s = screen.lock().unwrap(); (plain(&s.0), std::mem::take(&mut s.1)) };
            pty.gate.taken(n);
            // its own folder, which Claude Code may ask about the first time
            if !trusted && re!(r"(?i)trust (this folder|the files)").is_match(&text).unwrap_or(false) { pty.write("\r"); trusted = true }
            if done { break Err(format!("Claude Code stopped without publishing{}", last_line(&text).map(|l| format!(": {l}")).unwrap_or_default())) }
            if start.elapsed() > MOST { break Err("Publishing took over 150 seconds, so shellBay stopped it.".into()) }
            std::thread::sleep(Duration::from_millis(250));
        };
        pty.kill();
        got
    })();
    // the terminal lets go of its folder only once it has closed, a moment after it is told to
    for _ in 0..24 { if std::fs::remove_dir_all(&dir).is_ok() || !dir.exists() { break } std::thread::sleep(Duration::from_millis(250)) }
    r
}

/// Publishes with Claude Code, or the program SHELLBAY_PUBLISHER names in tests.
pub fn publish(file: &Path, title: &str, address: Option<&str>) -> Result<String, String> {
    let program = std::env::var("SHELLBAY_PUBLISHER").ok().filter(|p| !p.is_empty()).unwrap_or_else(|| "claude".into());
    publish_with(&program, file, title, address)
}

/// A terminal's text without its colours and cursor moves.
fn plain(t: &str) -> String { re!(r"\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[=>]").replace_all(t, "").into_owned() }
fn last_line(t: &str) -> Option<String> { t.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("PS ")).last().map(|l| crate::base::text::clean_line(l, 200)) }

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("shellbay-artifacts-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("chat/artifacts")).unwrap();
        std::fs::write(d.join("chat/artifacts/report.html"), "<title>Report</title><p>Hi").unwrap();
        std::fs::write(d.join("chat/notes.txt"), "x").unwrap();
        std::fs::write(d.join("outside.html"), "<p>no").unwrap();
        d
    }

    #[test]
    fn only_html_files_in_the_chats_folder() {
        let d = scratch("paths");
        let chat = d.join("chat");
        assert_eq!(inside(&chat, "artifacts/report.html").unwrap(), chat.join("artifacts/report.html").canonicalize().unwrap());
        assert!(inside(&chat, &chat.join("artifacts/report.html").display().to_string()).is_ok(), "a whole path inside it");
        assert!(inside(&chat, "../outside.html").unwrap_err().contains("outside this chat's folder"));
        assert!(inside(&chat, &d.join("outside.html").display().to_string()).unwrap_err().contains("outside this chat's folder"));
        assert!(inside(&chat, "notes.txt").unwrap_err().contains("HTML"));
        assert!(inside(&chat, "artifacts/missing.html").unwrap_err().contains("no file"));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A pretend Claude Code: it notes what it was given, and writes a link where the request says, or fails as told.
    fn pretend(d: &Path, fails: bool) -> String {
        let cmd = d.join("pretend.cmd");
        let log = d.join("pretend.log");
        let body = if fails { "@echo You are not signed in to Claude.\r\n@exit /b 1\r\n".to_string() } else {
            format!("@echo args=%*> \"{log}\"\r\n@type \"%SHELLBAY_PUBLISH_REQUEST%\" >> \"{log}\"\r\n@dir /b >> \"{log}\"\r\n@echo where=%CD%>> \"{log}\"\r\n@echo https://claude.ai/artifact/PRETEND1> \"%SHELLBAY_PUBLISH_LINK%\"\r\n", log = log.display())
        };
        std::fs::write(&cmd, body).unwrap();
        cmd.display().to_string()
    }

    #[test]
    fn a_publish_answers_with_the_link() {
        let d = scratch("publish");
        let file = d.join("chat/artifacts/report.html");
        assert_eq!(publish_with(&pretend(&d, false), &file, "Weekly report", Some("https://claude.ai/artifact/OLD1")).unwrap(), "https://claude.ai/artifact/PRETEND1");
        let log = std::fs::read_to_string(d.join("pretend.log")).unwrap();
        assert!(log.contains("--allowedTools") && log.contains("mcp__claude-artifacts__publish_files"), "only the artifact tools: {log}");
        assert!(log.contains("--settings"), "hooks off: {log}");
        assert!(log.contains("Weekly report") && log.contains("https://claude.ai/artifact/OLD1"), "the request names the title and the artifact to update: {log}");
        assert!(log.contains("report.html"), "the page is copied to where it runs: {log}");
        let ran = log.lines().find_map(|l| l.strip_prefix("where=")).unwrap().trim().to_owned();
        assert!(!Path::new(&ran).exists(), "its folder is gone afterwards: {ran}");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_publisher_that_ends_without_a_link_says_why() {
        let d = scratch("fails");
        let e = publish_with(&pretend(&d, true), &d.join("chat/artifacts/report.html"), "Report", None).unwrap_err();
        assert!(e.contains("not signed in"), "{e}");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Publishes for real with Claude Code, to the account signed in on this PC. Run by hand only: cargo test a_real_publish -- --ignored
    #[test]
    #[ignore]
    fn a_real_publish() {
        let d = scratch("real");
        let link = publish_with("claude", &d.join("chat/artifacts/report.html"), "shellBay publish check", None).unwrap();
        println!("published {link}");
        assert!(link.starts_with("https://claude.ai/"), "{link}");
        let _ = std::fs::remove_dir_all(&d);
    }
}
