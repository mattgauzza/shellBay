//! Terminals that are open outside shellBay, and the windows they are in. Nothing in them is changed.
use super::{drag::TERMINALS, recent};
use crate::base::{home::homes, types::Agent, win::{self, Load, Processes}};
use serde::Serialize;
use std::collections::HashMap;
use windows_sys::Win32::{Foundation::{HWND, LPARAM}, UI::WindowsAndMessaging::*};

const SHELLS: [(&str, &str); 6] = [("pwsh.exe", "PowerShell"), ("powershell.exe", "Windows PowerShell"), ("cmd.exe", "Command Prompt"), ("bash.exe", "Bash"), ("wsl.exe", "Linux"), ("nu.exe", "Nushell")];
const AGENTS: [(&str, Agent); 3] = [("claude.exe", Agent::Claude), ("codex.exe", Agent::Codex), ("copilot.exe", Agent::Copilot)];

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
    /// The shell may be in another folder by now. Windows only knows where it began.
    began_there: bool,
    load: Option<Load>,
    /// Its window can be brought forward.
    window: bool,
    /// Claude's chat, and whether it is busy with it.
    chat: Option<String>,
    working: bool,
}

struct Top { id: isize, pid: u32, class: String, title: String, visible: bool }
fn tops() -> Vec<Top> {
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
fn window_of<'a>(pid: u32, all: &Processes, tops: &'a [Top]) -> Option<&'a Top> {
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
        Some(Terminal {
            pid: root, name: agent.map_or_else(|| shell.unwrap_or("Terminal").into(), |a| match a.1 { Agent::Claude => "Claude", Agent::Codex => "Codex", _ => "Copilot" }.into()), agent: agent.map(|a| a.1),
            title: claude.map(|(_, c)| c.name.clone()).filter(|n| !n.is_empty()).or_else(|| window.map(|w| w.title.clone())).unwrap_or_default(),
            folder: win::folder_of(agent.map_or(root, |a| a.0)), began_there: agent.is_none() && shell != Some("Command Prompt"), load: win::load_in(root, &all),
            window: window.is_some(), chat: claude.map(|(id, _)| id.clone()), working: claude.is_some_and(|(_, c)| c.state == "working"),
        })
    }).collect();
    out.sort_by(|a, b| (a.agent.is_none(), &a.name, a.pid).cmp(&(b.agent.is_none(), &b.name, b.pid)));
    out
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
    const NEW_CONSOLE: u32 = 0x10;
    let dir = std::env::temp_dir().join(format!("shellbay-test-outside-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // the older console, so that the test does not add a tab to a terminal that is in use
    let mut host = std::process::Command::new(r"C:\Windows\System32\conhost.exe").args(["cmd.exe", "/k", "title shellbay test"]).current_dir(&dir).creation_flags(NEW_CONSOLE).spawn().unwrap();
    let mut found = None;
    for _ in 0..50 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        let (all, tops) = (Processes::now(), tops());
        let Some(cmd) = all.all().find(|p| all.name(*p) == Some("cmd.exe") && all.above(*p).first() == Some(&host.id())) else { continue };
        // the tests themselves run in a shell, so this one is part of that terminal and not one of its own
        assert!(!roots(&all, Some(host.id())).contains_key(&cmd), "what the keeper runs is not outside");
        if let (Some(_), Some(f)) = (window_of(cmd, &all, &tops), win::folder_of(cmd)) { found = Some((f, win::load_in(cmd, &all).is_some())); break }
    }
    win::end_tree(host.id());
    let _ = host.wait();
    assert_eq!(found, Some((dir.display().to_string(), true)));
    let _ = std::fs::remove_dir_all(dir);
}
