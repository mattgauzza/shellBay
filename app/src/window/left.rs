//! Remembers which terminals are open outside shellBay, and which agents are in them, so that they can be opened again after a power cut or a restart.
use super::{outside, recent::{self, Chat}};
use crate::base::{home::{Homes, homes, user_folder, write_whole}, now, types::Agent, win};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, path::{Path, PathBuf}, sync::Mutex};

/// While Windows shuts down, programs end one after another. One that ended this shortly before shellBay did was not closed by the person.
const GRACE: i64 = 2 * 60_000;
/// Codex and Copilot do not say whether they are busy. One whose log grew this recently is.
const FRESH: i64 = 60_000;
const MOST: usize = 200;

#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Open {
    agent: Agent, chat_id: String, working: bool, pid: u32, began: u64,
    /// It was in the Claude app and not in a terminal.
    app: bool,
    /// For a terminal without an agent: its shell, its folder and what ran in it.
    shell: Option<(String, String, String)>,
    /// When it was no longer there.
    gone: Option<i64>,
}
#[derive(Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept { /** Open now. */ open: Vec<Open>, /** Cut off, and not opened again yet. */ cut: Vec<Open>, /** Answered already, while Claude still lists them as open. */ done: Vec<(String, u64)> }

/// A chat that was cut off, as the window lists it.
#[derive(Serialize)]
pub struct Cut { #[serde(flatten)] chat: Chat, working: bool, app: bool }

pub struct Left { file: PathBuf, kept: Mutex<Kept> }
impl Left {
    /// What was still open when shellBay last stopped, and does not run anymore, was cut off.
    pub fn read(home: &Path) -> Self {
        let file = home.join("outside.json");
        let was: Kept = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let kept = begin(was, stale(&homes(), win::booted()), |o| win::started(o.pid) == Some(o.began));
        let me = Self { file, kept: Mutex::new(kept) };
        me.save();
        me
    }
    fn save(&self) { let _ = write_whole(&self.file, &serde_json::to_string(&*self.kept.lock().unwrap()).unwrap_or_default()); }
    fn change(&self, f: impl FnOnce(&mut Kept)) {
        { let mut k = self.kept.lock().unwrap(); let before = k.clone(); f(&mut k); if *k == before { return } }
        self.save();
    }
    /// Looks at what is open now. Called every few seconds.
    pub fn look(&self, keeper: Option<u32>) {
        if win::shutting_down() { return }
        let seen = open_now(keeper, &homes());
        self.change(|k| {
            k.cut.retain(|c| !seen.iter().any(|s| s.chat_id == c.chat_id));
            k.open = next(&k.open, seen, now());
        });
    }
    /// Those that were cut off, the latest first.
    pub fn cut(&self) -> Vec<Cut> {
        let all = self.kept.lock().unwrap().cut.clone();
        let mut out: Vec<Cut> = all.into_iter().filter_map(|o| Some(Cut { chat: match o.shell { Some((name, folder, runs)) => Chat::plain(o.chat_id, name, &folder, runs, win::unix(o.began))?, None => recent::find(o.agent, &o.chat_id, &homes())? }, working: o.working, app: o.app })).collect();
        out.sort_by_key(|c| std::cmp::Reverse(c.chat.at));
        out
    }
    pub fn forget(&self, chats: &[&str]) { self.change(|k| { let (gone, stay): (Vec<_>, Vec<_>) = std::mem::take(&mut k.cut).into_iter().partition(|c| chats.contains(&c.chat_id.as_str())); k.cut = stay; k.done.extend(gone.into_iter().map(|c| (c.chat_id, c.began))) }) }
    /// The person ended shellBay. What they close from now on is not seen, so none of it may be called cut off later.
    pub fn stop(&self) { self.change(|k| k.open.clear()) }
}

fn begin(was: Kept, stale: Vec<Open>, runs: impl Fn(&Open) -> bool) -> Kept {
    let mut done = was.done;
    done.retain(|d| stale.iter().any(|s| (&s.chat_id, s.began) == (&d.0, d.1)));
    let stale: Vec<Open> = stale.into_iter().filter(|s| !done.contains(&(s.chat_id.clone(), s.began))).collect();
    let mut cut = was.cut;
    for o in was.open.into_iter().chain(stale).filter(|o| !runs(o)) { if !cut.iter().any(|c| c.chat_id == o.chat_id) { cut.push(Open { gone: None, ..o }) } }
    cut.truncate(MOST);
    Kept { open: vec![], cut, done }
}

/// The list as it is now. One that is gone stays for a moment, in case Windows is ending everything.
fn next(was: &[Open], seen: Vec<Open>, now: i64) -> Vec<Open> {
    let mut out = seen;
    for o in was {
        // the same program is in another chat now
        if out.iter().any(|s| s.chat_id == o.chat_id || (s.pid, s.began) == (o.pid, o.began)) { continue }
        let gone = o.gone.unwrap_or(now);
        if now - gone < GRACE { out.push(Open { gone: Some(gone), ..o.clone() }) }
    }
    out.sort_by(|a, b| a.chat_id.cmp(&b.chat_id));
    out
}

/// Chats that Claude still lists as open though they ended before Windows started. This covers the time in which shellBay did not run.
fn stale(at: &Homes, booted: i64) -> Vec<Open> {
    recent::listed(at).into_iter().filter(|c| c.by_hand && c.at < booted).map(|c| Open { agent: Agent::Claude, chat_id: c.chat, working: c.state == "working", pid: c.pid, began: c.began, app: c.place == Some("app"), shell: None, gone: None }).collect()
}

/// An idle shell in the folder where every shell starts says nothing about what someone was doing.
fn worth(folder: &str, runs: &str) -> bool {
    let is = |d: PathBuf| d.display().to_string().trim_end_matches('\\').eq_ignore_ascii_case(folder.trim_end_matches('\\'));
    let windows = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()));
    !runs.is_empty() || !(is(user_folder()) || Path::new(&folder.to_lowercase()).starts_with(windows.display().to_string().to_lowercase()))
}

fn open_now(keeper: Option<u32>, at: &Homes) -> Vec<Open> {
    let all = win::Processes::now();
    let mut out: Vec<Open> = recent::listed(at).into_iter().filter(|c| c.by_hand && c.runs() && !keeper.is_some_and(|k| all.above(c.pid).contains(&k)))
        .filter_map(|c| Some(Open { began: win::started(c.pid)?, agent: Agent::Claude, chat_id: c.chat, working: c.state == "working", pid: c.pid, app: c.place == Some("app"), shell: None, gone: None })).collect();
    if outside::shown() {
        out.extend(outside::plain(keeper, &all).into_iter().filter(|p| worth(&p.folder, &p.runs)).filter_map(|p| {
            let began = win::started(p.pid)?;
            Some(Open { agent: Agent::Shell, chat_id: format!("shell-{}-{began}", p.pid), working: !p.runs.is_empty(), pid: p.pid, began, app: false, shell: Some((p.name, p.folder, p.runs)), gone: None })
        }));
    }
    if !all.all().any(|p| all.name(p).is_some_and(|n| n.eq_ignore_ascii_case("codex.exe") || n.eq_ignore_ascii_case("copilot.exe"))) { return out }
    // the other two do not say which chat they have open, so it is the latest in that folder that was written to since they began
    let mut logs: HashMap<&str, Vec<(String, String, i64)>> = HashMap::new();
    for (pid, agent, folder) in outside::agents(keeper, &all) {
        if agent == Agent::Claude { continue }
        let (Some(began), Some(folder)) = (win::started(pid), folder) else { continue };
        let found = logs.entry(agent.name()).or_insert_with(|| recent::since(agent, win::unix(began), at));
        let Some(i) = found.iter().position(|(_, cwd, at)| *at >= win::unix(began) && cwd.trim_end_matches('\\').eq_ignore_ascii_case(folder.trim_end_matches('\\'))) else { continue };
        let (chat_id, _, at) = found.remove(i);
        out.push(Open { agent, chat_id, working: now() - at < FRESH, pid, began, app: false, shell: None, gone: None });
    }
    out
}

#[test]
fn a_shell_is_worth_keeping_for_its_folder_or_what_runs() {
    assert!(worth(r"C:\Projects\shop", "") && worth(r"C:\Windows\System32", "npm run dev"));
    assert!(!worth(r"C:\windows\System32\WindowsPowerShell\v1.0", "") && !worth(&user_folder().display().to_string(), ""));
}

#[test]
fn what_was_open_outside_is_offered_after_a_power_cut() {
    let one = |n: u32| Open { agent: Agent::Claude, chat_id: format!("chat {n}"), working: n == 1, pid: n, began: 7, app: false, shell: None, gone: None };
    let names = |l: &[Open]| l.iter().map(|o| o.chat_id.clone()).collect::<Vec<_>>();
    // closing one by hand: it is forgotten once it is clear that Windows goes on
    let open = next(&[one(1), one(2)], vec![one(1)], 1000);
    assert_eq!((names(&open), open[1].gone), (vec!["chat 1".into(), "chat 2".into()], Some(1000)));
    assert_eq!(names(&next(&open, vec![one(1)], 1000 + GRACE)), ["chat 1"]);
    // the same program went on to another chat
    assert_eq!(names(&next(&[one(1)], vec![Open { chat_id: "chat 9".into(), ..one(1) }], 1000)), ["chat 9"]);
    // everything ended, and shellBay with it
    let cut = begin(Kept { open, cut: vec![one(3)], done: vec![] }, vec![one(2), one(4)], |_| false).cut;
    assert_eq!(names(&cut), ["chat 3", "chat 1", "chat 2", "chat 4"]);
    assert!(cut[1].working);
    // only shellBay ended: what still runs was not cut off
    assert!(begin(Kept { open: vec![one(1)], ..Kept::default() }, vec![], |_| true).cut.is_empty());
    // Claude still lists one that was answered: it is not asked about again, until it was opened and cut off anew
    let said = begin(Kept { done: vec![("chat 2".into(), 7), ("chat 5".into(), 7)], ..Kept::default() }, vec![one(2), Open { began: 9, ..one(5) }], |_| false);
    assert_eq!((names(&said.cut), said.done), (vec!["chat 5".to_string()], vec![("chat 2".to_string(), 7)]));
}
