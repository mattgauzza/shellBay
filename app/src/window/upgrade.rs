//! Newer versions of the agents. An agent installed with npm is updated with npm; one installed another way updates itself.
//! An agent is only updated while none of its copies runs, because a running copy holds its files.
use crate::{base::win::{Processes, command_of}, re};
use serde::Serialize;
use serde_json::json;
use std::{fs, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{Arc, Mutex}, time::Duration};

const NO_WINDOW: u32 = 0x0800_0000;
const FIRST: Duration = Duration::from_secs(90);
const EVERY: Duration = Duration::from_secs(3 * 60 * 60);
const FILE: &str = "agent-updates.json";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub agent: String,
    pub package: String,
    pub version: String,
    /** The newest version, once it is known. */ pub latest: Option<String>,
    /** One of its copies runs now. */ pub busy: bool,
    #[serde(skip)] folder: PathBuf,
    #[serde(skip)] prefix: PathBuf,
    #[serde(skip)] launcher: PathBuf,
}

static KNOWN: Mutex<Vec<Found>> = Mutex::new(vec![]);
static ONE: Mutex<()> = Mutex::new(());

/// The npm package an npm launcher starts, such as @openai/codex.
pub fn package_in(launcher: &str) -> Option<String> {
    let c = re!(r"node_modules[\\/]((?:@[\w.-]+[\\/])?[\w.-]+)[\\/]").captures(launcher).ok()??;
    Some(c[1].replace('\\', "/"))
}
/// Whether b is a later version than a, going by the numbers in them.
pub fn newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| v.split(['.', '-', '+']).take(3).map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (pa, pb) = (parts(a), parts(b));
    pb > pa && !b.contains('-')
}

fn hidden(program: &str) -> Command { let mut c = Command::new("cmd"); c.args(["/d", "/c", program]).stdin(Stdio::null()).creation_flags(NO_WINDOW); c }

/// The agents installed with npm, and what version each is.
fn installed(agents: &[&str]) -> Vec<Found> {
    let Ok(o) = Command::new("where.exe").args(agents).stderr(Stdio::null()).creation_flags(NO_WINDOW).output() else { return vec![] };
    let mut out: Vec<Found> = vec![];
    for line in String::from_utf8_lossy(&o.stdout).lines().map(str::trim) {
        if let Some(f) = found_at(Path::new(line)) && !out.iter().any(|o| o.agent == f.agent) { out.push(f) }
    }
    out
}
/// The npm package an npm launcher such as C:\Users\me\AppData\Roaming\npm\codex.cmd starts, and its version.
fn found_at(file: &Path) -> Option<Found> {
    if !file.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd")) { return None }
    let agent = file.file_stem()?.to_string_lossy().to_lowercase();
    let (prefix, text) = (file.parent()?, fs::read_to_string(file).ok()?);
    let package = package_in(&text)?;
    let folder = prefix.join("node_modules").join(&package);
    let version = version_in(&folder)?;
    Some(Found { agent, package, version, latest: None, busy: false, folder, prefix: prefix.into(), launcher: file.into() })
}
/// The first version number in what a program printed.
/// The version the agent says it is. Some agents update themselves past the version npm put in place.
fn version_of(launcher: &Path) -> Option<String> {
    let mut c = Command::new("cmd").arg("/d").arg("/c").arg(launcher).arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).creation_flags(NO_WINDOW).spawn().ok()?;
    let until = std::time::Instant::now() + Duration::from_secs(20);
    while c.try_wait().ok()?.is_none() {
        if std::time::Instant::now() > until { crate::base::win::end_tree(c.id()); return None }
        std::thread::sleep(Duration::from_millis(100));
    }
    let mut out = String::new();
    std::io::Read::read_to_string(&mut c.stdout.take()?, &mut out).ok()?;
    version_said(&out)
}
fn version_said(text: &str) -> Option<String> { Some(re!(r"\d+\.\d+\.\d+").find(text).ok()??.as_str().to_owned()) }
fn version_in(folder: &Path) -> Option<String> { fs::read_to_string(folder.join("package.json")).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())?["version"].as_str().map(str::to_owned) }
fn latest(package: &str) -> Option<String> {
    let o = hidden("npm").args(["view", package, "version"]).stderr(Stdio::null()).output().ok().filter(|o| o.status.success())?;
    Some(String::from_utf8_lossy(&o.stdout).trim().to_owned()).filter(|v| re!(r"^\d+\.\d+\.\d+$").is_match(v).unwrap_or(false))
}
/// Whether a copy of it runs: its own program, or node running its files.
fn busy(found: &[Found]) -> Vec<bool> {
    let all = Processes::now();
    let names: Vec<(u32, String)> = all.all().filter_map(|p| Some((p, all.name(p)?.to_lowercase()))).collect();
    found.iter().map(|f| {
        let (own, folder) = (format!("{}.exe", f.agent), f.folder.display().to_string().to_lowercase());
        names.iter().any(|(p, n)| *n == own || n == "node.exe" && command_of(*p).is_some_and(|c| c.to_lowercase().contains(&folder)))
    }).collect()
}

pub fn auto(home: &Path) -> bool { fs::read_to_string(home.join(FILE)).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).is_some_and(|v| v["auto"] == true) }
pub fn set_auto(home: &Path, on: bool) -> bool { fs::write(home.join(FILE), json!({ "auto": on }).to_string()).is_ok() }

/// Looks again at what is installed and what is newest. Gives every npm agent.
pub fn look(agents: &[&str]) -> Vec<Found> {
    let _one = ONE.lock().unwrap();
    let mut found = installed(agents);
    std::thread::scope(|t| for f in &mut found { t.spawn(|| { f.latest = latest(&f.package); if let Some(v) = version_of(&f.launcher) { f.version = v } }); });
    let now = busy(&found);
    for (f, b) in found.iter_mut().zip(now) { f.busy = b }
    *KNOWN.lock().unwrap() = found.clone();
    found
}
/// What was found last, with whether each runs now.
pub fn known() -> Vec<Found> {
    let mut found = KNOWN.lock().unwrap().clone();
    let now = busy(&found);
    for (f, b) in found.iter_mut().zip(now) { f.busy = b }
    found
}

/// Installs the newest version of one agent. Gives the version it has now.
pub fn update(agent: &str) -> Result<String, String> {
    let _one = ONE.lock().unwrap();
    let Some(f) = KNOWN.lock().unwrap().iter().find(|f| f.agent == agent).cloned() else { return Err("That agent was not installed with npm".into()) };
    let name = f.agent[..1].to_uppercase() + &f.agent[1..];
    if busy(std::slice::from_ref(&f))[0] { return Err(format!("{name} is running. Close its sessions and try again.")) }
    let o = hidden("npm").args(["install", "-g", "--prefix"]).arg(&f.prefix).arg(format!("{}@latest", f.package)).output().map_err(|e| e.to_string())?;
    if !o.status.success() {
        let said = String::from_utf8_lossy(&o.stderr);
        let line = said.lines().find(|l| l.contains("ERR!") && !l.trim_end().ends_with("ERR!")).unwrap_or("npm could not install it").trim();
        return Err(format!("{name} was not updated: {line}"));
    }
    let now = version_of(&f.launcher).or_else(|| version_in(&f.folder)).unwrap_or_default();
    if let Some(k) = KNOWN.lock().unwrap().iter_mut().find(|k| k.agent == agent) { k.version = now.clone() }
    Ok(now)
}

/// Looks soon after the start and every few hours. With auto update on, an agent that none of its copies runs is updated.
pub async fn watch(s: Arc<super::Shell>, agents: &'static [&'static str]) {
    tokio::time::sleep(FIRST).await;
    loop {
        let home = s.home.clone();
        let found = tokio::task::spawn_blocking(move || {
            let found = look(agents);
            if auto(&home) {
                for f in found.iter().filter(|f| !f.busy && f.latest.as_deref().is_some_and(|l| newer(&f.version, l))) { let _ = update(&f.agent); }
                return known()
            }
            found
        }).await.unwrap_or_default();
        s.windows.all(&json!({ "t": "agents", "list": found }));
        tokio::time::sleep(EVERY).await;
    }
}

#[test]
fn the_package_and_its_version_are_read_from_the_launcher() {
    assert_eq!(package_in(r#"@IF EXIST "%dp0%\node.exe" ( "%dp0%\node.exe" "%dp0%\node_modules\@openai\codex\bin\codex.js" %* )"#).as_deref(), Some("@openai/codex"));
    assert_eq!(package_in(r#""%dp0%\node_modules\aider-chat\bin\x.js""#).as_deref(), Some("aider-chat"));
    assert_eq!(package_in("@echo off\r\nC:\\tools\\claude.exe %*"), None);
    assert_eq!([version_said("GitHub Copilot CLI 1.0.128.\nRun 'copilot update' to check for updates."), version_said("2.1.353 (Claude Code)"), version_said("codex-cli 0.179.0"), version_said("usage: x")], [Some("1.0.128".into()), Some("2.1.353".into()), Some("0.179.0".into()), None]);
    assert!(newer("1.0.128", "1.0.129") && newer("2.1.9", "2.1.10") && !newer("2.1.10", "2.1.9") && !newer("1.0.0", "1.0.0") && !newer("1.0.0", "1.1.0-beta.1"));
}

/// Installs an old version of a small npm program in a folder of its own, then updates it. Needs the internet.
#[test]
#[ignore]
fn an_old_npm_program_is_updated_while_it_does_not_run() {
    let dir = std::env::temp_dir().join(format!("shellbay-test-npm-{}", std::process::id()));
    assert!(hidden("npm").args(["install", "-g", "--prefix"]).arg(&dir).arg("cowsay@1.5.0").stdout(Stdio::null()).status().unwrap().success());
    let f = found_at(&dir.join("cowsay.cmd")).expect("found");
    assert_eq!((f.package.as_str(), f.version.as_str()), ("cowsay", "1.5.0"));
    let newest = latest("cowsay").unwrap();
    KNOWN.lock().unwrap().push(f);
    assert_eq!(update("cowsay"), Ok(newest));
    let _ = fs::remove_dir_all(dir);
}
