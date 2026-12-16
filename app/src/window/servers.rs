//! The servers named in the person's own SSH settings. shellBay keeps no passwords or keys, and never changes these files.
use crate::{base::{home::{NO_WINDOW, user_folder}, text::clean_line}, keeper::launch::{host_ok, ssh}, re};
use serde::Serialize;
use std::{fs, io::{Read, Write}, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Command, Stdio}, time::{Duration, Instant}};

/// SHELLBAY_SSH_CONFIG is for the tests.
fn settings() -> PathBuf { std::env::var_os("SHELLBAY_SSH_CONFIG").map_or_else(|| user_folder().join(".ssh").join("config"), PathBuf::from) }
pub fn hosts() -> Vec<String> { let mut out = vec![]; read(&settings(), 0, &mut out); out }

fn read(file: &Path, deep: usize, out: &mut Vec<String>) {
    let Ok(text) = fs::read_to_string(file) else { return };
    for l in text.lines() {
        let Some(m) = re!(r"(?i)^\s*(host|include)(?:\s*=\s*|\s+)(.+?)\s*$").captures(l).ok().flatten() else { continue };
        for w in m[2].split_whitespace().map(|w| w.trim_matches('"')) {
            if m[1].eq_ignore_ascii_case("host") {
                // patterns are rules for several servers, not a server
                if !w.contains(['*', '?', '!']) && !out.iter().any(|h| h == w) && out.len() < 500 { out.push(w.into()) }
            } else if deep < 4 { for f in included(file, w) { read(&f, deep + 1, out) } }
        }
    }
}
/// The files an Include line names. Only the last part may have a star in it.
fn included(from: &Path, name: &str) -> Vec<PathBuf> {
    let path = match name.strip_prefix("~/") { Some(rest) => user_folder().join(rest), None => from.parent().unwrap_or(Path::new("")).join(name) };
    let last = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let Some((a, b)) = last.split_once('*') else { return vec![path] };
    let mut all: Vec<PathBuf> = fs::read_dir(path.parent().unwrap_or(Path::new(""))).into_iter().flatten().flatten().filter(|e| { let n = e.file_name().to_string_lossy().into_owned(); n.len() >= a.len() + b.len() && n.starts_with(a) && n.ends_with(b) }).map(|e| e.path()).collect();
    all.sort();
    all
}

/// How a server is doing. Sizes are in bytes, as used and whole.
#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum State { On, /** It is there, but wants a password. */ SignIn, /** This PC has not been there before. */ New, Changed, #[default] Off }
#[derive(Serialize, Default, Debug)]
pub struct Look { pub state: State, note: String, os: Option<String>, up: Option<u64>, cpu: Option<u64>, memory: Option<[u64; 2]>, disk: Option<[u64; 2]>, heat: Option<u64>, restart: bool }

const LOOK: Duration = Duration::from_secs(25);
/// It never asks anything, and never accepts a server it does not know.
const OPTIONS: [&str; 13] = ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=8", "-o", "ConnectionAttempts=1", "-o", "ClearAllForwardings=yes", "-o", "RemoteCommand=none"];

/// Asks a server how it is doing, with the keys Windows' own ssh would use.
pub fn look(host: &str) -> Look {
    let off = |note: &str| Look { note: note.into(), ..Look::default() };
    if !host_ok(host) { return off("That is not the name of a server") }
    let made = ssh().and_then(|exe| Command::new(exe).args(OPTIONS).args(["--", host, "sh"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).creation_flags(NO_WINDOW).spawn().map_err(|e| e.to_string()));
    let mut child = match made { Ok(c) => c, Err(e) => return off(&e) };
    if let Some(mut i) = child.stdin.take() { let _ = i.write_all(include_str!("look.sh").replace('\r', "").as_bytes()); }
    let all = |r: Option<Box<dyn Read + Send>>| std::thread::spawn(move || { let mut b = vec![]; if let Some(r) = r { let _ = r.take(64 << 10).read_to_end(&mut b); } String::from_utf8_lossy(&b).into_owned() });
    let (said, why) = (all(child.stdout.take().map(|o| Box::new(o) as _)), all(child.stderr.take().map(|o| Box::new(o) as _)));
    let end = Instant::now() + LOOK;
    let code = loop {
        match child.try_wait() { Ok(Some(c)) => break c.code(), Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(50)), _ => { let _ = child.kill(); let _ = child.wait(); return off("It did not answer in time") } }
    };
    told(code, &said.join().unwrap_or_default(), &why.join().unwrap_or_default())
}
fn told(code: Option<i32>, said: &str, why: &str) -> Look {
    let has = |p: &str| why.contains(p);
    let with = |state, note: &str| Look { state, note: note.into(), ..Look::default() };
    if code == Some(255) {
        if has("IDENTIFICATION HAS CHANGED") { return with(State::Changed, "It has a different identity than before") }
        if has("Host key verification failed") || has("host key is known") { return with(State::New, "This PC has not connected to it before. Start a session to sign in once.") }
        if has("Permission denied") || has("Too many authentication failures") { return with(State::SignIn, "It wants a password, so its details cannot be read without a key") }
        if has("Could not resolve hostname") { return with(State::Off, "It was not found on the network") }
        if has("timed out") || has("No route to host") { return with(State::Off, "It does not answer") }
        if has("Connection refused") { return with(State::Off, "It is there, but does not accept ssh") }
        return with(State::Off, &why.lines().rev().find(|l| !l.trim().is_empty()).map_or_else(|| "The connection ended".into(), |l| clean_line(l, 160)))
    }
    let get = |k: &str| said.lines().find_map(|l| l.trim().strip_prefix(k)?.strip_prefix('=')).map(str::trim).filter(|v| !v.is_empty());
    let n = |v: &str| v.parse::<f64>().ok().filter(|n| *n >= 0.).map(|n| n as u64);
    let two = |k: &str| { let (a, b) = get(k)?.split_once(' ')?; Some([n(a)?, n(b).filter(|b| *b > 0)?]) };
    Look {
        state: State::On, note: String::new(), os: get("os").map(|t| clean_line(t, 80)), up: get("up").and_then(n), cpu: get("cpu").and_then(n).map(|c| c.min(100)), memory: two("memory"), disk: two("disk"),
        heat: get("heat").and_then(n).map(|h| if h > 1000 { h / 1000 } else { h }).filter(|h| (1..150).contains(h)), restart: get("restart").is_some(),
    }
}

#[test]
fn a_server_says_how_it_is() {
    let l = told(Some(0), "os=Ubuntu 24.04.3 LTS\nup=90061\nmemory=4.2e+09 16000000000\ndisk=10 100\nheat=48500\nrestart=1\ncpu=7\n", "");
    assert_eq!((l.state, l.os.as_deref(), l.up, l.cpu, l.memory, l.disk, l.heat, l.restart), (State::On, Some("Ubuntu 24.04.3 LTS"), Some(90061), Some(7), Some([4_200_000_000, 16_000_000_000]), Some([10, 100]), Some(48), true));
    // one without a Unix shell is there all the same
    assert_eq!(told(Some(1), "", "'sh' is not recognized").state, State::On);
    for (why, state) in [("me@x: Permission denied (publickey,password).", State::SignIn), ("Host key verification failed.", State::New), ("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.", State::Changed), ("ssh: connect to host x port 22: Connection timed out", State::Off)] { assert_eq!(told(Some(255), "", why).state, state) }
}

#[test]
fn servers_come_from_the_settings_and_what_they_include() {
    let dir = std::env::temp_dir().join(format!("shellbay-test-ssh-{}", std::process::id()));
    fs::create_dir_all(dir.join("more")).unwrap();
    fs::write(dir.join("config"), "Include more/*.conf\n# Host no\nHost box *.corp\n  HostName 10.0.0.1\nhost=web \"api\"\nHost *\nMatch host x\n").unwrap();
    fs::write(dir.join("more").join("a.conf"), "Host first box\nInclude ../config\n").unwrap();
    let mut out = vec![];
    read(&dir.join("config"), 0, &mut out);
    assert_eq!(out, ["first", "box", "web", "api"]);
    fs::remove_dir_all(dir).unwrap();
}
