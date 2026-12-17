//! Terminals that are open outside shellBay, and the windows they are in. Nothing in them is changed.
use super::{drag::TERMINALS, recent};
use crate::{re, base::{home::homes, project::project_of, text::clean_line, types::Agent, win::{self, Load, Processes}}};
use serde::Serialize;
use std::collections::HashMap;
use windows_sys::Win32::{Foundation::{HWND, LPARAM}, UI::WindowsAndMessaging::*};

pub const SHELLS: [(&str, &str); 6] = [("pwsh.exe", "PowerShell"), ("powershell.exe", "Windows PowerShell"), ("cmd.exe", "Command Prompt"), ("bash.exe", "Bash"), ("wsl.exe", "Linux"), ("nu.exe", "Nushell")];
pub const AGENTS: [(&str, Agent); 3] = [("claude.exe", Agent::Claude), ("codex.exe", Agent::Codex), ("copilot.exe", Agent::Copilot)];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Terminal {
    pid: u32,
    /// What is in it: the shell, or the agent running there.
    name: String,
    agent: Option<Agent>,
    /// The title of its window, or what Claude calls the session.
    title: String,
    folder: Option<String>,
    project: String,
    project_root: String,
    /// What runs in it, when that is not an agent.
    runs: String,
    /// The shell may be in another folder by now. Windows only knows where it began.
    began_there: bool,
    load: Option<Load>,
    /// Its window can be brought forward.
    window: bool,
    /// Claude's chat, and whether it is busy with it.
    chat: Option<String>,
    working: bool,
}

pub struct Top { id: isize, pid: u32, class: String, title: String, visible: bool }
pub fn tops() -> Vec<Top> {
    unsafe extern "system" fn each(w: HWND, to: LPARAM) -> i32 {
        unsafe {
            let mut pid = 0;
            GetWindowThreadProcessId(w, &mut pid);
            (*(to as *mut Vec<Top>)).push(Top { id: w as isize, pid, class: super::drag::text(w, GetClassNameW), title: super::drag::text(w, GetWindowTextW), visible: IsWindowVisible(w) != 0 });
        }
        1
    }
    let mut all: Vec<Top> = vec![];
    unsafe { EnumWindows(Some(each), &raw mut all as LPARAM); }
    all
}
/// The terminal window a process is in. With several windows or tabs of one terminal, it may be another of them.
pub fn window_of<'a>(pid: u32, all: &Processes, tops: &'a [Top]) -> Option<&'a Top> {
    let shown = |t: &&Top| t.visible && TERMINALS.contains(&t.class.as_str());
    // Windows says a console window belongs to the program in it
    tops.iter().filter(shown).find(|t| t.pid == pid)
        .or_else(|| { let hidden = tops.iter().find(|t| t.pid == pid && t.class == "PseudoConsoleWindow")?; let owner = unsafe { GetAncestor(hidden.id as HWND, GA_ROOTOWNER) } as isize; tops.iter().filter(shown).find(|t| t.id == owner) })
        .or_else(|| all.above(pid).into_iter().find_map(|p| tops.iter().filter(shown).find(|t| t.pid == p)))
}

/// The outermost shell or agent around each one, so that a shell inside a shell counts once.
fn roots(all: &Processes, keeper: Option<u32>) -> HashMap<u32, Vec<(u32, Agent)>> {
    let known = |p: u32| all.name(p).is_some_and(|n| SHELLS.iter().any(|s| s.0.eq_ignore_ascii_case(n)) || AGENTS.iter().any(|a| a.0.eq_ignore_ascii_case(n)));
    let mut out: HashMap<u32, Vec<(u32, Agent)>> = HashMap::new();
    for pid in all.all().filter(|p| known(*p)) {
        let above = all.above(pid);
        if keeper.is_some_and(|k| above.contains(&k)) { continue }
        let root = above.into_iter().rev().find(|p| known(*p)).unwrap_or(pid);
        let found = out.entry(root).or_default();
        if let Some(a) = all.name(pid).and_then(|n| AGENTS.iter().find(|a| a.0.eq_ignore_ascii_case(n))) { found.push((pid, a.1)) }
    }
    out
}

/// The agents in terminals outside shellBay, each with its folder.
pub fn agents(keeper: Option<u32>, all: &Processes) -> Vec<(u32, Agent, Option<String>)> {
    let tops = tops();
    roots(all, keeper).into_iter().filter(|(root, _)| window_of(*root, all, &tops).is_some())
        .filter_map(|(_, agents)| agents.into_iter().min_by_key(|a| all.above(a.0).len())).map(|(pid, a)| (pid, a, win::folder_of(pid))).collect()
}

pub fn list(keeper: Option<u32>) -> Vec<Terminal> {
    let (all, tops, claudes) = (Processes::now(), tops(), recent::running(&homes()));
    let mut out: Vec<Terminal> = roots(&all, keeper).into_iter().filter_map(|(root, agents)| {
        let claude = claudes.iter().find(|(_, c)| c.pid == root || all.above(c.pid).contains(&root));
        let window = window_of(root, &all, &tops);
        // without a window it is a helper of some program, unless Claude itself says it is a session
        if window.is_none() && claude.is_none() { return None }
        // the outermost agent is the one a person is talking to
        let agent = claude.map(|(_, c)| (c.pid, Agent::Claude)).or_else(|| agents.into_iter().min_by_key(|a| all.above(a.0).len()));
        let shell = all.name(root).and_then(|n| SHELLS.iter().find(|s| s.0.eq_ignore_ascii_case(n))).map(|s| s.1);
        let folder = win::folder_of(agent.map_or(root, |a| a.0));
        let (project, project_root) = folder.as_deref().map(|f| project_of(std::path::Path::new(f))).unwrap_or_default();
        Some(Terminal {
            project, project_root, pid: root, name: agent.map_or_else(|| shell.unwrap_or("Terminal").into(), |a| match a.1 { Agent::Claude => "Claude", Agent::Codex => "Codex", _ => "Copilot" }.into()), agent: agent.map(|a| a.1),
            runs: if agent.is_some() { String::new() } else { running_in(root, &all).1 },
            title: claude.map(|(_, c)| c.name.clone()).filter(|n| !n.is_empty()).or_else(|| window.map(|w| w.title.clone())).unwrap_or_default(),
            folder, began_there: agent.is_none() && shell != Some("Command Prompt"), load: win::load_in(root, &all),
            window: window.is_some(), chat: claude.map(|(id, _)| id.clone()), working: claude.is_some_and(|(_, c)| c.state == "working"),
        })
    }).collect();
    out.sort_by(|a, b| (a.agent.is_none(), &a.name, a.pid).cmp(&(b.agent.is_none(), &b.name, b.pid)));
    out
}

/// False in tests and while pictures are taken, which must not show what someone has open.
pub fn shown() -> bool { std::env::var_os("SHELLBAY_SHELLS").is_none_or(|v| v != "0") }

/// A terminal without an agent in it.
pub struct Plain { pub pid: u32, pub name: String, pub folder: String, pub runs: String }
pub fn plain(keeper: Option<u32>, all: &Processes) -> Vec<Plain> {
    let (tops, me) = (tops(), all.above(std::process::id()));
    roots(all, keeper).into_iter().filter(|(root, agents)| agents.is_empty() && !me.contains(root) && window_of(*root, all, &tops).is_some()).filter_map(|(pid, _)| {
        let shell = all.name(pid)?;
        let (child, runs) = running_in(pid, all);
        Some(Plain { pid, name: SHELLS.iter().find(|s| s.0.eq_ignore_ascii_case(shell))?.1.into(), folder: child.and_then(win::folder_of).or_else(|| win::folder_of(pid))?, runs })
    }).collect()
}
/// What was started in a shell and still runs, and the command for it.
pub fn running_in(shell: u32, all: &Processes) -> (Option<u32>, String) {
    let child = all.under(shell).into_iter().find(|p| all.name(*p).is_some_and(|n| !n.eq_ignore_ascii_case("conhost.exe")));
    (child, child.and_then(win::command_of).map(|c| as_typed(&c)).unwrap_or_default())
}
/// A command as someone would type it, on one line and without passwords or keys.
pub fn as_typed(command: &str) -> String {
    let c = clean_line(command, 1000);
    let c = re!(r#"(?i)^"?[^"]*?\\node(?:\.exe)?"?\s+"?[^"]*?\\(npm|npx)-cli\.js"?"#).replace(&c, "$1").into_owned();
    let c = re!(r#"^(?:"[^"]*\\([\w.+-]+?)(?:\.exe|\.EXE)?"|[^"\s]*\\([\w.+-]+?)(?:\.exe|\.EXE)?)(?=\s|$)"#).replace(&c, "$1$2").into_owned();
    let c = re!(r#"(?i)((?:^|\s)(?:--?|/)?[\w.-]*(?:token|passw(?:or)?d|pwd|secret|api-?_?key|access-?_?key|credential)[\w.-]*(?:\s*[=:]\s*|\s+))(?:"[^"]*"|\S+)"#).replace_all(&c, "$1…").into_owned();
    re!(r"(://[^/\s:@]+:)[^/\s@]+@").replace_all(&c, "$1…@").trim().to_owned()
}
#[test]
fn a_running_command_is_kept_as_it_was_typed_without_its_secrets() {
    for (from, to) in [
        (r#""C:\Program Files\nodejs\node.exe" "C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js" run dev"#, "npm run dev"),
        (r#""C:\Python\python.exe" -m http.server 8000"#, "python -m http.server 8000"),
        (r"C:\WINDOWS\system32\ping.exe -t host", "ping -t host"),
        ("ssh\r\nrm -rf x", "ssh rm -rf x"),
        (r#"tool --api-key abc123 --password="a b" --port 80"#, "tool --api-key … --password=… --port 80"),
        ("psql postgres://me:hunter2@db/app", "psql postgres://me:…@db/app"),
    ] { assert_eq!(as_typed(from), to) }
}

/// The shell that a chat was started from, in a terminal window.
#[derive(Serialize)]
pub struct Shell { chat: String, pid: u32, /** As text, because it is too large a number for the window. */ began: String }
pub fn shells(chats: &[String], keeper: Option<u32>) -> Vec<Shell> {
    let (all, tops) = (Processes::now(), tops());
    let roots = roots(&all, keeper);
    recent::running(&homes()).into_iter().filter(|(chat, _)| chats.contains(chat)).filter_map(|(chat, c)| {
        let pid = *all.above(c.pid).first()?;
        (roots.contains_key(&pid) && is_shell(&all, pid) && window_of(pid, &all, &tops).is_some()).then_some(Shell { chat, pid, began: win::started(pid)?.to_string() })
    }).collect()
}
fn is_shell(all: &Processes, pid: u32) -> bool { all.name(pid).is_some_and(|n| SHELLS.iter().any(|s| s.0.eq_ignore_ascii_case(n))) }
/// Ends those shells that have nothing running in them anymore, which closes their window or tab. Gives how many.
pub fn close_empty(shells: &[(u32, u64)], keeper: Option<u32>) -> usize {
    let (all, tops) = (Processes::now(), tops());
    let roots = roots(&all, keeper);
    shells.iter().filter(|(pid, began)| {
        let empty = all.under(*pid).into_iter().all(|p| all.name(p).is_some_and(|n| n.eq_ignore_ascii_case("conhost.exe")));
        empty && is_shell(&all, *pid) && roots.contains_key(pid) && window_of(*pid, &all, &tops).is_some() && win::end_as(*pid, *began, 0)
    }).count()
}

/// Brings the window of one of those terminals forward.
pub fn show(pid: u32, keeper: Option<u32>) -> bool {
    let (all, tops) = (Processes::now(), tops());
    if !roots(&all, keeper).contains_key(&pid) { return false }
    let Some(w) = window_of(pid, &all, &tops) else { return false };
    unsafe {
        if IsIconic(w.id as HWND) != 0 { ShowWindow(w.id as HWND, SW_RESTORE); }
        SetForegroundWindow(w.id as HWND) != 0
    }
}

/// Run it with "npm run test:seen".
#[test]
#[ignore = "opens a console window"]
fn a_console_opened_by_hand_is_found_with_its_folder() {
    use std::os::windows::process::CommandExt;
    let dir = std::env::temp_dir().join(format!("shellbay-test-outside-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // the older console, so that the test does not add a tab to a terminal that is in use. It stays minimized.
    let made = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &format!("(Start-Process conhost.exe -ArgumentList 'cmd.exe','/k','title shellbay test' -WindowStyle Minimized -WorkingDirectory '{}' -PassThru).Id", dir.display())]).creation_flags(crate::base::home::NO_WINDOW).output().unwrap();
    let host: u32 = String::from_utf8_lossy(&made.stdout).trim().parse().unwrap();
    let mut found = None;
    for _ in 0..50 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        let (all, tops) = (Processes::now(), tops());
        let Some(cmd) = all.all().find(|p| all.name(*p) == Some("cmd.exe") && all.above(*p).first() == Some(&host)) else { continue };
        // the tests themselves run in a shell, so this one is part of that terminal and not one of its own
        assert!(!roots(&all, Some(host)).contains_key(&cmd), "what the keeper runs is not outside");
        if let (Some(_), Some(f)) = (window_of(cmd, &all, &tops), win::folder_of(cmd)) { 
            let mine = plain(None, &all).into_iter().find(|t| t.pid == cmd).unwrap();
            assert_eq!((mine.name.as_str(), mine.runs.as_str(), mine.folder == f), ("Command Prompt", "", true));
            found = Some((f, win::load_in(cmd, &all).is_some()));
            // it is closed only as the one that was seen before
            let began = win::started(cmd).unwrap();
            assert_eq!(close_empty(&[(cmd, began + 1)], None), 0);
            assert_eq!(close_empty(&[(cmd, began)], Some(host)), 0, "what the keeper runs is left alone");
            assert_eq!(close_empty(&[(cmd, began)], None), 1);
            for _ in 0..50 { if win::started(host).is_none() { break } std::thread::sleep(std::time::Duration::from_millis(100)) }
            assert!(win::started(host).is_none(), "its window closes too");
            break
        }
    }
    win::end_tree(host);
    assert_eq!(found, Some((dir.display().to_string(), true)));
    let _ = std::fs::remove_dir_all(dir);
}
