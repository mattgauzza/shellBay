//! Programs that an agent left running, such as a server or a long job, and the commands it runs now. They have no window and belong to no terminal, so nothing else shows them.
use super::{commands, outside::{self, AGENTS, SHELLS}};
use crate::base::{activity::Activity, home::user_folder, text::is_chat_id, win::{self, Port, Processes}};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, io::{Read, Write}, net::{TcpStream, ToSocketAddrs}, path::Path, time::Duration};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    pid: u32,
    /// As text, because it is too large a number for the window.
    began: String,
    at: i64,
    /// The command, without passwords or keys.
    runs: String,
    folder: String,
    /// Which of the projects that were asked about it is in.
    root: String,
    ports: Vec<Port>,
    memory: u64,
    /// The chat and the session it was started from, as far as that is known.
    chat: Option<String>,
    session: Option<String>,
    /// Since when it has not used the processor or had anything connected to it, as far as this window has seen.
    quiet: Option<i64>,
}
#[derive(Deserialize)]
pub struct Which { pid: u32, began: String, root: String }

/// Something without a port counts once it has run for this long.
const LASTS_MS: i64 = 60_000;
/// A command that an agent is still waiting for, or that it sent to the background.
const COMMAND_MS: i64 = 10_000;
/// Helpers that programs keep for themselves and that nobody started on purpose.
const OWN: [&str; 4] = ["conhost.exe", "git.exe", "openconsole.exe", "explorer.exe"];
/// The words of a command, without quotes.
fn plain(text: &str) -> Vec<String> { text.split(|c: char| c.is_whitespace() || c == ';').map(|w| w.trim_matches(['"', '\'']).to_lowercase()).filter(|w| !w.is_empty()).collect() }
fn is(name: &str, all: &[&str]) -> bool { all.iter().any(|n| n.eq_ignore_ascii_case(name)) }

/// The programs that run by themselves in these projects, the latest first.
pub fn list(roots: &[String], keeper: Option<u32>) -> Vec<Program> {
    // everything is in a whole drive or in a person's own folder
    let roots: Vec<&String> = roots.iter().filter(|r| { let p = Path::new(r); p.is_absolute() && p.parent().is_some() && p != user_folder() }).collect();
    if roots.is_empty() { return vec![] }
    let root_of = |folder: &str| {
        let f = folder.to_lowercase();
        roots.iter().filter(|r| { let r = r.to_lowercase(); f == r || f.strip_prefix(&r).is_some_and(|rest| rest.starts_with('\\')) }).max_by_key(|r| r.len()).map(|r| (*r).clone())
    };
    let (all, ports) = (Processes::now(), win::ports());
    let agent = |p: u32| all.name(p).is_some_and(|n| AGENTS.iter().any(|a| a.0.eq_ignore_ascii_case(n)));
    let mut found: BTreeMap<u32, Vec<Port>> = all.all().filter(|p| all.alone(*p)).map(|p| (p, vec![])).collect();
    for (pid, open) in ports {
        let above = all.above(pid);
        // in a terminal it is what that terminal runs, which is listed already. Under an agent, or by itself, it is not
        let at = if above.iter().any(|p| agent(*p)) { pid } else { above.last().copied().unwrap_or(pid) };
        let to = found.entry(at).or_default();
        for p in open { if !to.iter().any(|t| t.port == p.port) { to.push(p) } }
    }
    let (tops, shown) = (outside::tops(), win::with_windows());
    let mut out: Vec<Program> = found.into_iter().filter_map(|(pid, mut ports)| {
        let name = all.name(pid)?;
        if Some(pid) == keeper || agent(pid) || is(name, &OWN) || name.to_lowercase().starts_with("shellbay") { return None }
        let folder = win::folder_of(pid)?;
        let root = root_of(&folder)?;
        let shell = SHELLS.iter().any(|s| s.0.eq_ignore_ascii_case(name));
        // what has a window is seen already
        if ports.is_empty() && shown.contains(&pid) || shell && outside::window_of(pid, &all, &tops).is_some() { return None }
        // an agent that runs by itself is a session
        if all.under(pid).into_iter().any(agent) { return None }
        let runs = if shell {
            // what the shells in it are there for
            let inner = all.under(pid).into_iter().find(|p| all.name(*p).is_some_and(|n| !is(n, &OWN) && !SHELLS.iter().any(|s| s.0.eq_ignore_ascii_case(n))))?;
            outside::as_typed(&win::command_of(inner)?)
        } else { outside::as_typed(&win::command_of(pid)?) };
        if runs.is_empty() { return None }
        ports.sort_by_key(|p| p.port);
        let began = win::started(pid)?;
        // commands of an agent come and go by themselves
        if ports.is_empty() && crate::base::now() - win::unix(began) < LASTS_MS { return None }
        // Git Bash keeps what it was given to itself, so what it started is asked too
        let given: Vec<_> = std::iter::once(pid).chain(all.under(pid)).take(12).map(|p| win::given(p, &["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "SHELLBAY_SESSION"])).collect();
        let first = |i: usize| given.iter().find_map(|g| g[i].clone());
        Some(Program { chat: first(0).or_else(|| first(1)).filter(|c| is_chat_id(c)), session: first(2), pid, began: began.to_string(), at: win::unix(began), runs, folder, root, ports, memory: win::load_in(pid, &all).map_or(0, |l| l.memory()), quiet: None })
    }).collect();
    for c in commands::list(&all) {
        // what a command started is part of it, also when Git Bash lost sight of it
        let words = plain(&c.text);
        let mut open = vec![];
        out.retain_mut(|p| { let part = p.chat == c.chat && (p.pid == c.pid || all.above(p.pid).contains(&c.pid) || p.at >= c.at && plain(&p.runs).iter().all(|w| words.contains(w))); if part { open.append(&mut p.ports) } !part });
        if open.is_empty() && crate::base::now() - c.at < COMMAND_MS { continue }
        let place = || { let own = win::folder_of(c.pid); let at = own.as_deref().and_then(root_of).map(|r| (own.clone().unwrap_or_default(), r)); at.or_else(|| { let f = win::folder_of(c.agent)?; let r = root_of(&f)?; Some((f, r)) }) };
        let (Some((folder, root)), Some(began)) = (place(), win::started(c.pid)) else { continue };
        out.push(Program { pid: c.pid, began: began.to_string(), at: c.at, runs: c.text, folder, root, ports: open, memory: win::load_in(c.pid, &all).map_or(0, |l| l.memory()), chat: c.chat.filter(|c| is_chat_id(c)), session: c.session, quiet: None });
    }
    out.sort_by_key(|p| std::cmp::Reverse(p.at));
    // whether each does anything, from what was seen of it each time it was listed
    static SEEN: std::sync::Mutex<Option<Activity>> = std::sync::Mutex::new(None);
    let (conns, at) = (win::connections(), crate::base::now());
    // a look that failed part way leaves what it saw, which is still good
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let seen = seen.get_or_insert_with(Activity::default);
    for p in &mut out {
        let Ok(began) = p.began.parse::<u64>() else { continue };
        let tree: Vec<u32> = std::iter::once(p.pid).chain(all.under(p.pid)).collect();
        seen.look(p.pid, began, win::load_in(p.pid, &all).map_or(0, |l| l.cpu()), tree.iter().map(|t| conns.get(t).copied().unwrap_or(0)).sum(), at, p.at);
        p.quiet = seen.quiet_since(p.pid, began);
    }
    // what ended is forgotten
    seen.forget_ended();
    out
}

/// Ends one of them with everything it started. Only what is in the list can be ended, and only as the one that was seen.
pub fn stop(w: &Which, keeper: Option<u32>) -> bool {
    if !list(std::slice::from_ref(&w.root), keeper).iter().any(|p| p.pid == w.pid && p.began == w.began) { return false }
    win::end_tree(w.pid);
    win::started(w.pid).map(|b| b.to_string()).as_deref() != Some(&w.began)
}

/// The web address of a port, after asking it whether it speaks plainly. None when nobody answers.
pub fn address(host: &str, port: u16) -> Option<String> {
    let wait = Duration::from_millis(1500);
    let mut to = (host, port).to_socket_addrs().ok()?.find_map(|a| TcpStream::connect_timeout(&a, wait).ok())?;
    let _ = (to.set_read_timeout(Some(wait)), to.set_write_timeout(Some(wait)));
    let mut said = [0; 5];
    let plain = write!(to, "GET / HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n").is_ok() && match to.read_exact(&mut said) {
        Ok(()) => &said == b"HTTP/",
        // a slow page is still a page. One that hangs up wants to be spoken to in secret
        Err(e) => matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut),
    };
    let host = if host.contains(':') { format!("[{host}]") } else { host.into() };
    Some(format!("{}://{host}:{port}", if plain { "http" } else { "https" }))
}

#[test]
fn a_program_left_running_is_found_and_stopped() {
    use std::os::windows::process::CommandExt;
    let dir = std::env::temp_dir().join(format!("shellbay-test-left-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("in")).unwrap();
    let root = std::fs::canonicalize(&dir).unwrap().display().to_string().trim_start_matches(r"\\?\").to_owned();
    // a shell starts it hidden and ends, as agents do
    let js = "require('http').createServer((q,s)=>s.end('hi')).listen(0,'127.0.0.1');setTimeout(()=>{},6e4)";
    let script = format!("Start-Process node -WindowStyle Hidden -WorkingDirectory '{root}\\in' -ArgumentList '-e','\"{js}\"','--','--token','abc123'", js = js.replace('\'', "''"));
    assert!(std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).creation_flags(0x0800_0000).status().unwrap().success());
    let roots = [root.clone()];
    let mut one = None;
    for _ in 0..100 { one = list(&roots, None).into_iter().find(|p| !p.ports.is_empty()); if one.is_some() { break } std::thread::sleep(Duration::from_millis(100)) }
    let p = one.expect("it is found");
    assert!(p.runs.starts_with("node -e") && !p.runs.contains("abc123") && p.folder.ends_with(r"\in") && p.root == root, "{p:?}");
    assert!(!p.ports[0].open);
    assert_eq!(address("127.0.0.1", p.ports[0].port), Some(format!("http://127.0.0.1:{}", p.ports[0].port)));
    assert!(list(&[format!("{root}-other")], None).is_empty());
    let which = |began: &str| Which { pid: p.pid, began: began.into(), root: root.clone() };
    assert!(!stop(&which("1"), None), "another program with its number stays");
    assert!(stop(&which(&p.began), None));
    assert!(list(&roots, None).is_empty());
    let _ = std::fs::remove_dir_all(dir);
}
/// Run by hand: what agents on this PC are running now. ROOT is a project.
#[test]
#[ignore]
fn what_runs_here() { let t = std::time::Instant::now(); for p in list(&[std::env::var("ROOT").unwrap()], None) { println!("{} {}s {:?} {:?} {:?}", p.pid, (crate::base::now() - p.at) / 1000, p.chat, p.ports.iter().map(|x| x.port).collect::<Vec<_>>(), p.runs.chars().take(150).collect::<String>()) } println!("{:?}", t.elapsed()); }
