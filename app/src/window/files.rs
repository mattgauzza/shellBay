//! What a session is working with: from the agent's log, and from git so that changes made by commands also show.
use super::{open::{built, resolve, shown, viewable}, usage::Used};
use crate::{base::{home::{Homes, NO_WINDOW, homes}, logs::{Fact, Who, lines_of, log_of, patched, time}, text::is_chat_id, types::Agent}, re};
use serde::Serialize;
use serde_json::Value;
use std::{collections::{HashMap, HashSet}, fs::{self, File}, io::{Read, Seek, SeekFrom}, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{Arc, Mutex}};

const CHUNK: u64 = 1 << 20;
const MOST_READ: u64 = 96 << 20;
const MOST_ROWS: usize = 40;
const MOST_COUNTED: usize = 60;
const MOST_SHOWN: usize = 12;
/// How many files and folders are looked at outside git.
const MOST_LOOKED: usize = 4000;
/// Folders that tools fill by themselves.
const MADE_BY_TOOLS: [&str; 12] = ["node_modules", "target", "build", "dist", "out", "bin", "obj", "__pycache__", "venv", "vendor", "coverage", "tmp"];
const COUNT_SIZE: u64 = 2 << 20;

#[derive(Clone)]
pub struct Asked { pub agent: Agent, pub chat: Option<String>, pub cwd: String }
#[derive(Serialize)]
pub struct Row { /** When the agent pointed to it last, and whether that was since the person's last message. Only for those it pointed to. */ said: i64, latest: bool, /** Clicking it shows it in Explorer. */ place: bool, file: String, name: String, folder: String, added: Option<u64>, removed: Option<u64> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View { root: String, branch: Option<String>, changed: usize, added: u64, removed: u64, shown: Vec<Row>, edited: Vec<Row>, read: Vec<Row>, others: Vec<Row>, more: usize, reads_known: bool }

struct Use { file: PathBuf, edit: bool, at: u64 }
struct Pointed { file: PathBuf, sure: bool, at: u64, said: i64 }
#[derive(Default)]
struct Log { file: PathBuf, offset: u64, rest: Vec<u8>, uses: HashMap<String, Use>, shown: HashMap<String, Pointed>, count: u64, /// The count when the person last said something.
    turn: u64, used: Used, /// When the chat began, as far as it was read.
    began: i64 }
struct Change { file: PathBuf, added: Option<u64>, removed: Option<u64>, fresh: bool }
struct Repo { root: PathBuf, branch: String, changes: Vec<Change>, filters: Settings }
type Settings = Vec<(String, String)>;

fn key(f: &Path) -> String { f.to_string_lossy().to_lowercase() }

/// A repository can name programs for git to run. Looking at a folder must not run them.
fn git(cwd: &Path, args: &[&str]) -> Option<Vec<u8>> { git_with(cwd, args, &[]) }
fn git_with(cwd: &Path, args: &[&str], settings: &[(String, String)]) -> Option<Vec<u8>> {
    let mut c = Command::new("git");
    c.arg("-C").arg(cwd).args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=off", "-c", "core.hooksPath=NUL"]).args(args).env("GIT_TERMINAL_PROMPT", "0").env("GIT_NO_LAZY_FETCH", "1").stdin(Stdio::null()).creation_flags(NO_WINDOW);
    // not as "-c", which a name with "=" in it would get around
    c.env("GIT_CONFIG_COUNT", settings.len().to_string());
    for (i, (k, v)) in settings.iter().enumerate() { c.env(format!("GIT_CONFIG_KEY_{i}"), k).env(format!("GIT_CONFIG_VALUE_{i}"), v); }
    let out = c.output().ok()?;
    // looking for settings that are not there is not a failure
    (out.status.success() || args[0] == "config" && out.status.code() == Some(1)).then_some(out.stdout)
}
/// The files git knows or would add, as paths below the folder. None outside a repository.
pub fn listed(cwd: &Path, most: usize) -> Option<Vec<String>> {
    let out = git(cwd, &["ls-files", "-co", "--exclude-standard", "-z"])?;
    let all: Vec<String> = out.split(|b| *b == 0).filter(|f| !f.is_empty()).take(most).map(|f| String::from_utf8_lossy(f).into_owned()).collect();
    (!all.is_empty()).then_some(all)
}
/// Puts the person's own settings back over the programs a folder names for reading its files. None when they are not known.
fn filters(root: &Path) -> Option<Settings> {
    let all = lossy(Some(git(root, &["config", "--show-scope", "-z", "--get-regexp", r"^filter\."])?));
    let (mut own, mut theirs): (HashMap<String, String>, Vec<String>) = (HashMap::new(), vec![]);
    let mut parts = all.split('\0');
    while let (Some(scope), Some(entry)) = (parts.next(), parts.next()) {
        let (k, v) = entry.split_once('\n').unwrap_or((entry, "true"));
        if matches!(scope, "system" | "global") { own.insert(k.into(), v.into()); } else { theirs.push(k.into()) }
    }
    Some(theirs.into_iter().map(|k| { let v = own.get(&k).cloned().unwrap_or_else(|| if k.ends_with(".required") { "false".into() } else { String::new() }); (k, v) }).collect())
}
fn lossy(b: Option<Vec<u8>>) -> String { String::from_utf8_lossy(&b.unwrap_or_default()).into_owned() }

/// The files one line of an agent's log says it used, and whether it changed them.
fn uses_in(agent: Agent, line: &str) -> Vec<(String, bool)> {
    let parse = |mark: &str| line.contains(mark).then(|| serde_json::from_str::<Value>(line).ok()).flatten().unwrap_or(Value::Null);
    match agent {
        Agent::Claude => parse("\"tool_use\"")["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use").filter_map(|b| {
            let file = b["input"]["file_path"].as_str().or_else(|| b["input"]["notebook_path"].as_str())?;
            match b["name"].as_str()? { "Read" => Some((file.into(), false)), "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => Some((file.into(), true)), _ => None }
        }).collect(),
        Agent::Copilot => {
            let m = parse("\"tool.execution_start\"");
            let (Some(file), Some(tool)) = (m["data"]["arguments"]["path"].as_str(), m["data"]["toolName"].as_str()) else { return vec![] };
            let edit = ["edit", "create", "str_replace", "insert", "write"].iter().any(|t| tool.starts_with(t));
            if edit || tool == "view" { vec![(file.into(), edit)] } else { vec![] }
        }
        Agent::Codex => {
            let m = parse("*** ");
            let p = &m["payload"];
            if !p["type"].as_str().is_some_and(|t| t.ends_with("_call")) { return vec![] }
            patched(p["input"].as_str().or_else(|| p["arguments"].as_str()).unwrap_or("")).into_iter().map(|f| (f, true)).collect()
        }
        _ => vec![],
    }
}

fn decoded(t: &str) -> String {
    let (b, mut out, mut i) = (t.as_bytes(), vec![], 0);
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| t.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())).flatten();
        out.push(hex.unwrap_or(b[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).unwrap_or_else(|_| t.into())
}
/// With the few variables that stand for a person's folders filled in.
fn in_full(t: &str) -> String {
    let Some(m) = re!(r"(?i)^%(temp|tmp|userprofile|localappdata|appdata)%(?=[\\/]|$)").captures(t).ok().flatten() else { return t.into() };
    std::env::var(m[1].to_uppercase()).map_or_else(|_| t.into(), |v| format!("{v}{}", &t[m[0].len()..]))
}
/// Files that changed in a folder since then, the latest first. This is for folders without git, and for agents that write files in ways their log does not show.
fn touched(root: &Path, since: i64) -> Vec<PathBuf> {
    // a whole drive or a person's own folder has everything in it
    if since == 0 || root.parent().is_none() || root == crate::base::home::user_folder() { return vec![] }
    let (mut found, mut folders, mut left) = (vec![], std::collections::VecDeque::from([root.to_owned()]), MOST_LOOKED);
    while let Some(d) = folders.pop_front() {
        for e in fs::read_dir(d).into_iter().flatten().flatten() {
            left -= 1;
            if left == 0 { folders.clear(); break }
            let (name, Ok(m)) = (e.file_name().to_string_lossy().to_lowercase(), e.metadata()) else { continue };
            if name.starts_with('.') || m.is_symlink() { continue }
            if m.is_dir() { if !MADE_BY_TOOLS.contains(&name.as_str()) { folders.push_back(e.path()) } }
            else if let Some(t) = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|t| t.as_millis() as i64).filter(|t| *t >= since) { found.push((t, e.path())) }
        }
    }
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().map(|f| f.1).collect()
}
/// Files an agent points to in what it says, in order, and whether that alone makes them worth a look.
fn pointed(facts: &[Fact], cwd: &Path) -> Vec<(PathBuf, bool)> {
    let mut out: Vec<(usize, PathBuf, bool)> = vec![];
    for f in facts {
        let Fact::Said { who: Who::Agent, text, .. } = f else { continue };
        let text = text.as_str();
        let mut add = |t: &str, at: usize, linked: bool, whole: bool| {
            let t = t.trim();
            let t = if t.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("file:")) {
                let Some(p) = tauri::Url::parse(t).ok().and_then(|u| u.to_file_path().ok()) else { return };
                p.display().to_string()
            } else if linked { decoded(t) } else { t.into() };
            // an address, or a file on another PC. A single letter is a drive.
            if re!(r"(?i)^[\\/]{2}|^[a-z][a-z0-9+.-]+:").is_match(&t).unwrap_or(true) { return }
            let t = in_full(&t);
            let file = resolve(cwd, &re!(r"(\.\w+):\d+(:\d+)?$").replace(&t, "$1"));
            // a folder only counts when it is meant as one: linked, or set apart as code
            let folder = whole && !viewable(&file) && !built(&file) && file.is_dir() && file != cwd;
            if viewable(&file) || built(&file) || folder { let sure = linked || shown(&file); out.push((at, file, sure)) }
        };
        for m in re!(r"\]\((?:<([^>\n]+)>|([^)\s]+))\)").captures_iter(text).flatten() { if let Some(g) = m.get(1).or_else(|| m.get(2)) { add(g.as_str(), g.start(), true, true) } }
        for m in re!(r"`([^`\n]{3,300})`").captures_iter(text).flatten() { add(&m[1], m.get(0).map_or(0, |g| g.start()), false, true) }
        for m in re!(r#"[A-Za-z]:[\\/][^<>:"|?*\n\r`]{1,300}?\.[A-Za-z0-9]{2,10}(?![\w.\\/])"#).find_iter(text).flatten() { add(m.as_str(), m.start(), false, false) }
        for m in re!(r"(?<![\w\\/:.])(?:~[\\/]|\.{1,2}[\\/])?(?:[\w@.+-]{1,120}[\\/]){0,40}\.?[\w@+-][\w@.+-]{0,120}\.[A-Za-z]\w{0,9}(?![\w\\/])").find_iter(text).flatten() { add(m.as_str(), m.start(), false, false) }
    }
    out.sort_by_key(|x| x.0);
    out.into_iter().map(|(_, f, s)| (f, s)).collect()
}

/// A file the agent named from the folder its commands ran in, not the chat's: "runs/own/knight.jpg" said in prototypes/live.
/// When it isn't in the chat's folder, a folder the chat already used that ends the same way is where it is.
fn rebase<'a>(cwd: &Path, file: &Path, known: impl IntoIterator<Item = &'a PathBuf>) -> PathBuf {
    let Ok(said) = file.strip_prefix(cwd) else { return file.to_owned() };
    let Some(dir) = said.parent().filter(|d| !d.as_os_str().is_empty()) else { return file.to_owned() };
    let dir = key(dir);
    for k in known {
        let mut at = k.parent();
        while let Some(a) = at.filter(|a| a.starts_with(cwd) && *a != cwd) {
            if key(a).ends_with(&format!("\\{dir}")) && let Some(base) = a.to_str().map(|s| &s[..s.len() - dir.len()]) { return Path::new(base).join(said) }
            at = a.parent();
        }
    }
    file.to_owned()
}

#[derive(Default)]
pub struct Watch { logs: Mutex<HashMap<String, Arc<Mutex<Log>>>> }
impl Watch {
    pub fn look(&self, q: &Asked) -> View { self.look_in(q, &homes()) }
    fn look_in(&self, q: &Asked, at: &Homes) -> View {
        let cwd = Path::new(&q.cwd);
        let (log, repo) = std::thread::scope(|s| { let r = s.spawn(|| repo(cwd)); (self.read(q, at), r.join().unwrap_or(None)) });
        let log = log.as_ref().map(|l| l.lock().unwrap());
        let mut uses: Vec<&Use> = log.as_ref().map_or(vec![], |l| l.uses.values().collect());
        uses.sort_by_key(|u| std::cmp::Reverse(u.at));
        let wrote: HashSet<String> = uses.iter().filter(|u| u.edit).map(|u| key(&u.file)).collect();
        let mut points: Vec<&Pointed> = log.as_ref().map_or(vec![], |l| l.shown.values().filter(|p| p.sure || wrote.contains(&key(&p.file)) || l.began > 0 && changed_since(&p.file, l.began, p.file.is_dir())).collect());
        points.sort_by_key(|p| std::cmp::Reverse(p.at));
        let root = repo.as_ref().map_or(cwd, |r| &r.root);
        let changes: &[Change] = repo.as_ref().map_or(&[], |r| &r.changes);
        let by: HashMap<String, &Change> = changes.iter().map(|c| (key(&c.file), c)).collect();
        let turn = log.as_ref().map_or(0, |l| l.turn);
        let row = |file: &Path| {
            let (c, folder) = (by.get(&key(file)), file.parent().unwrap_or(file));
            Row { said: 0, latest: false, place: built(file) || file.is_dir(), file: file.display().to_string(), name: name(file), folder: inside(root, folder).unwrap_or_else(|| folder.display().to_string()), added: c.and_then(|c| c.added), removed: c.and_then(|c| c.removed) }
        };
        let shown: Vec<&Pointed> = points.into_iter().filter(|p| p.file.exists()).take(MOST_SHOWN).collect();
        let first: HashSet<String> = shown.iter().map(|p| key(&p.file)).collect();
        let listed: HashSet<String> = wrote.into_iter().chain(first.iter().cloned()).collect();
        let loose = if repo.is_none() { log.as_ref().map_or(vec![], |l| touched(cwd, l.began)) } else { vec![] };
        let others: Vec<&Path> = changes.iter().map(|c| c.file.as_path()).chain(loose.iter().map(PathBuf::as_path)).filter(|f| !listed.contains(&key(f))).collect();
        View {
            root: root.display().to_string(), branch: repo.as_ref().map(|r| r.branch.clone()), changed: changes.len(), added: changes.iter().filter_map(|c| c.added).sum(), removed: changes.iter().filter_map(|c| c.removed).sum(),
            shown: shown.iter().map(|p| Row { said: p.said, latest: p.at > turn, ..row(&p.file) }).collect(),
            edited: uses.iter().filter(|u| u.edit && !first.contains(&key(&u.file))).take(MOST_ROWS).map(|u| row(&u.file)).collect(),
            read: uses.iter().filter(|u| !u.edit).take(MOST_ROWS).map(|u| row(&u.file)).collect(),
            others: others.iter().take(MOST_ROWS).map(|f| row(f)).collect(), more: others.len().saturating_sub(MOST_ROWS), reads_known: matches!(q.agent, Agent::Claude | Agent::Copilot),
        }
    }

    /// What the chat has used, when its agent writes that down.
    pub fn used(&self, q: &Asked) -> Option<Used> { let l = self.read(q, &homes())?; let u = l.lock().unwrap().used.clone(); (u.at > 0).then(|| u.fresh()) }

    /// Reads what was added to the chat's log since the last look.
    fn read(&self, q: &Asked, at: &Homes) -> Option<Arc<Mutex<Log>>> {
        let chat = q.chat.as_deref().filter(|c| is_chat_id(c) && q.agent.chats())?;
        let name = format!("{:?} {chat}", q.agent);
        let there = self.logs.lock().unwrap().get(&name).cloned();
        let log = match there {
            Some(l) => l,
            None => { let file = log_of(q.agent, chat, at)?; self.logs.lock().unwrap().entry(name).or_insert_with(|| Arc::new(Mutex::new(Log { file, ..Log::default() }))).clone() }
        };
        let mut l = log.lock().unwrap();
        l.catch_up(q.agent, Path::new(&q.cwd));
        drop(l);
        Some(log)
    }
}
impl Log {
    fn catch_up(&mut self, agent: Agent, cwd: &Path) -> Option<()> {
        let mut f = File::open(&self.file).ok()?;
        let size = f.metadata().ok()?.len();
        if size < self.offset { *self = Log { file: std::mem::take(&mut self.file), ..Log::default() } }
        if size - self.offset > MOST_READ { self.offset = size - MOST_READ; self.rest.clear(); self.used.part = agent == Agent::Claude }
        f.seek(SeekFrom::Start(self.offset)).ok()?;
        while self.offset < size {
            let mut b = std::mem::take(&mut self.rest);
            let n = f.by_ref().take(CHUNK.min(size - self.offset)).read_to_end(&mut b).unwrap_or(0);
            self.offset += n as u64;
            self.rest = b.split_off(b.iter().rposition(|c| *c == b'\n').map_or(0, |i| i + 1));
            for line in b.split(|c| *c == b'\n').map(String::from_utf8_lossy).filter(|s| !s.is_empty()) { self.line(agent, &line, cwd) }
            if n == 0 { break }
        }
        Some(())
    }
    fn line(&mut self, agent: Agent, line: &str, cwd: &Path) {
        self.used.line(agent, line);
        if self.began == 0 && let Some(m) = re!(r#""timestamp":"([^"]{10,40})""#).captures(line).ok().flatten() { self.began = time(&m[1]) }
        let facts = lines_of(agent, line);
        if facts.iter().any(|f| matches!(f, Fact::Said { who: Who::You, .. })) { self.turn = self.count }
        let said = facts.iter().map(|f| if let Fact::Said { who: Who::Agent, at, .. } = f { *at } else { 0 }).max().unwrap_or(0);
        for (file, sure) in pointed(&facts, cwd) {
            let file = if file.exists() { file } else { rebase(cwd, &file, self.uses.values().map(|u| &u.file).chain(self.shown.values().map(|p| &p.file))) };
            self.count += 1;
            let (k, at) = (key(&file), self.count);
            let sure = sure || self.shown.get(&k).is_some_and(|p| p.sure);
            self.shown.insert(k, Pointed { file, sure, at, said });
        }
        for (file, edit) in uses_in(agent, line) {
            let file = resolve(cwd, &file);
            if file.to_string_lossy().starts_with(r"\\") { continue }
            self.count += 1;
            let (k, at) = (key(&file), self.count);
            let edit = edit || self.uses.get(&k).is_some_and(|u| u.edit);
            self.uses.insert(k, Use { file, edit, at });
        }
    }
}
/// A file made by a command is not in the log as written, but its own time tells.
fn changed_since(file: &Path, at: i64, made: bool) -> bool { fs::metadata(file).and_then(|m| if made { m.created() } else { m.modified() }).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).is_some_and(|t| t.as_millis() as i64 >= at) }
fn name(file: &Path) -> String { file.file_name().unwrap_or_default().to_string_lossy().into() }
/// A folder as seen from the project's, with capitals not counting. None when it is somewhere else.
fn inside(root: &Path, folder: &Path) -> Option<String> {
    let (r, mut f) = (root.components(), folder.components());
    for c in r { if !f.next()?.as_os_str().eq_ignore_ascii_case(c.as_os_str()) { return None } }
    Some(f.as_path().display().to_string().replace('\\', "/"))
}

fn repo(cwd: &Path) -> Option<Repo> {
    let top = String::from_utf8(git(cwd, &["rev-parse", "--show-toplevel"])?).ok()?;
    // git follows links and mapped drives to the real folder. The agent's log names files by the way it was started.
    let up = String::from_utf8(git(cwd, &["rev-parse", "--show-cdup"])?).ok()?;
    let near = resolve(cwd, up.trim());
    let root = if near.join(".git").exists() { near } else { std::path::absolute(top.trim()).ok()? };
    let filters = filters(&root)?;
    let (branch, stats, fresh) = std::thread::scope(|s| {
        let b = s.spawn(|| git(&root, &["branch", "--show-current"]));
        let f = s.spawn(|| git(&root, &["ls-files", "--others", "--exclude-standard", "-z"]));
        (b.join().ok().flatten(), git_with(&root, &["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=dirty", "--numstat", "-z", "HEAD"], &filters), f.join().ok().flatten())
    });
    let mut changes = vec![];
    for line in lossy(stats).split('\0') {
        let mut p = line.splitn(3, '\t');
        if let (Some(a), Some(r), Some(name)) = (p.next(), p.next(), p.next()) { changes.push(Change { file: resolve(&root, name), added: a.parse().ok(), removed: r.parse().ok(), fresh: false }) }
    }
    for (i, name) in lossy(fresh).split('\0').filter(|n| !n.is_empty()).enumerate() {
        let file = resolve(&root, name);
        let small = i < MOST_COUNTED && fs::symlink_metadata(&file).is_ok_and(|m| m.is_file() && m.len() < COUNT_SIZE);
        let lines = small.then(|| fs::read(&file).ok()).flatten().filter(|b| !b.contains(&0)).map(|b| (b.iter().filter(|c| **c == b'\n').count() + usize::from(b.last().is_some_and(|c| *c != b'\n'))) as u64);
        changes.push(Change { file, added: lines, removed: lines.map(|_| 0), fresh: true });
    }
    let branch = lossy(branch).trim().to_owned();
    Some(Repo { root, branch: if branch.is_empty() { "no branch".into() } else { branch }, changes, filters })
}

#[derive(Serialize)]
pub struct Commit { text: String, at: i64 }
/// How a project stands: what is not committed yet, and what was committed last.
#[derive(Serialize)]
pub struct Standing { branch: String, changed: usize, added: u64, removed: u64, commits: Vec<Commit> }
pub fn standing(cwd: &Path) -> Option<Standing> {
    let r = repo(cwd)?;
    let last = lossy(git(&r.root, &["log", "-5", "--no-show-signature", "--format=%ct%x09%s"]));
    let commits = last.lines().filter_map(|l| { let (at, text) = l.split_once('\t')?; Some(Commit { text: text.chars().take(300).collect(), at: at.parse::<i64>().ok()? * 1000 }) }).collect();
    Some(Standing { changed: r.changes.len(), added: r.changes.iter().filter_map(|c| c.added).sum(), removed: r.changes.iter().filter_map(|c| c.removed).sum(), branch: r.branch, commits })
}

#[derive(Serialize)]
pub struct Compared {
    file: String, name: String, folder: String, added: Option<u64>, removed: Option<u64>,
    /// Lines in git's way of writing a comparison. Empty when the file is not text.
    text: String,
    cut: bool,
}
/// What changed since the last commit, file by file, to show inside shellBay.
pub fn review(cwd: &str) -> Result<Vec<Compared>, String> {
    const MOST: usize = 200;
    const LONGEST: usize = 200_000;
    let r = repo(Path::new(cwd)).ok_or("This folder has no earlier version to compare with")?;
    let mut left = 4_000_000usize;
    Ok(r.changes.iter().take(MOST).map(|c| {
        let path = inside(&r.root, &c.file).unwrap_or_default();
        let mut text = if c.added.is_none() || left == 0 { String::new() } else if c.fresh {
            let body = lossy(fs::read(&c.file).ok());
            format!("@@ -0,0 +1,{} @@\n{}", body.lines().count(), body.lines().map(|l| format!("+{l}\n")).collect::<String>())
        } else {
            let whole = lossy(git_with(&r.root, &["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=dirty", "--no-color", "HEAD", "--", &format!(":(literal){path}")], &r.filters));
            whole.find("\n@@ ").map_or_else(String::new, |i| whole[i + 1..].to_owned())
        };
        let cut = text.len() > LONGEST;
        if cut { let mut n = LONGEST; while !text.is_char_boundary(n) { n -= 1 } text.truncate(n) }
        left = left.saturating_sub(text.len());
        Compared { file: c.file.display().to_string(), name: name(&c.file), folder: path.rsplit_once('/').map_or("", |p| p.0).into(), added: c.added, removed: c.removed, text, cut }
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    /// A folder's own settings can name a program that git runs on each changed file.
    #[test]
    fn a_path_said_from_a_folder_the_agent_worked_in_is_found_there() {
        let (cwd, so_far) = (Path::new(r"C:\w"), PathBuf::from(r"C:\w\prototypes\live\runs\own\so-far.jpg"));
        let said = cwd.join(r"runs\own\knight.jpg");
        assert_eq!(rebase(cwd, &said, [&so_far]), PathBuf::from(r"C:\w\prototypes\live\runs\own\knight.jpg"), "it worked in prototypes\\live");
        assert_eq!(rebase(cwd, &cwd.join("knight.jpg"), [&so_far]), cwd.join("knight.jpg"), "a bare name says nothing about its folder");
        assert_eq!(rebase(cwd, &said, [&PathBuf::from(r"C:\w\other\x.jpg")]), said, "no folder of the chat ends that way");
    }

    #[test]
    fn looking_at_changes_runs_nothing_the_folder_names() {
        let dir = std::env::temp_dir().join(format!("shellbay-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let run = |a: &[&str]| assert!(Command::new("git").arg("-C").arg(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(a).output().unwrap().status.success(), "{a:?}");
        run(&["init", "-q"]);
        fs::write(dir.join(".gitattributes"), "a.txt filter=x\nb.txt filter=y=z\n").unwrap();
        for f in ["a.txt", "b.txt"] { fs::write(dir.join(f), "one\n").unwrap() }
        run(&["add", "-A"]);
        run(&["commit", "-qm", "x"]);
        for n in ["x", "y=z"] {
            run(&["config", &format!("filter.{n}.clean"), "echo ran >> ran.mark; cat"]);
            run(&["config", &format!("filter.{n}.required"), "true"]);
        }
        for f in ["a.txt", "b.txt"] { fs::write(dir.join(f), "one\ntwo\n").unwrap() }
        let r = review(&dir.display().to_string()).unwrap();
        let ran = dir.join("ran.mark").exists();
        let _ = fs::remove_dir_all(&dir);
        assert!(!ran, "it ran");
        assert_eq!(r.iter().filter(|c| c.text.contains("+two")).count(), 2);
    }
    #[test]
    fn a_session_shows_what_it_uses_and_points_to() {
        let dir = std::env::temp_dir().join(format!("shellbay-test-files-{}", std::process::id()));
        let (chat, work) = ("11111111-2222-4333-8444-555555555555", dir.join("work"));
        let logs = dir.join("claude").join("projects").join("p");
        fs::create_dir_all(&logs).unwrap();
        fs::create_dir_all(work.join("src")).unwrap();
        assert!(git(&work, &["init", "-q"]).is_some());
        fs::write(work.join("src").join("a.ts"), "one\ntwo\n").unwrap();
        fs::write(work.join("my shot.png"), "x").unwrap();
        fs::write(work.join("notes.md"), "x").unwrap();
        let w = work.display().to_string().replace('\\', "\\\\");
        let say = |t: &str| format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"text","text":"{t}"}},{{"type":"tool_use","name":"Edit","input":{{"file_path":"{w}\\src\\a.ts"}}}},{{"type":"tool_use","name":"Read","input":{{"file_path":"{w}\\r.ts"}}}}]}}}}"#) + "\n";
        let log = logs.join(format!("{chat}.jsonl"));
        fs::write(&log, say(&format!("See {w}\\\\my shot.png and notes.md and gone.png"))).unwrap();
        let (at, watch) = (Homes { more: vec![], claude: dir.join("claude"), codex: dir.join("x"), copilot: dir.join("x") }, Watch::default());
        let q = Asked { agent: Agent::Claude, chat: Some(chat.into()), cwd: work.display().to_string() };
        let names = |r: &[Row]| r.iter().map(|r| format!("{}/{}", r.folder, r.name)).collect::<Vec<_>>();
        let v = watch.look_in(&q, &at);
        assert_eq!((names(&v.shown), names(&v.edited), names(&v.read)), (vec!["/my shot.png".into()], vec!["src/a.ts".into()], vec!["/r.ts".into()]));
        assert_eq!((v.changed, v.edited[0].added, names(&v.others)), (3, Some(2), vec!["/notes.md".to_owned()]));
        fs::write(&log, fs::read_to_string(&log).unwrap() + &say("Read [the notes](notes.md)")).unwrap();
        let v = watch.look_in(&q, &at);
        assert_eq!((names(&v.shown), v.shown.iter().all(|r| r.latest)), (vec!["/notes.md".to_owned(), "/my shot.png".into()], true));
        // once the person has said something, what was there before that is no longer the latest
        fs::write(&log, fs::read_to_string(&log).unwrap() + r#"{"type":"user","message":{"content":"thanks"}}"# + "\n" + &say("Also see my shot.png or `my shot.png`")).unwrap();
        assert_eq!(watch.look_in(&q, &at).shown.iter().map(|r| (r.name.as_str(), r.latest)).collect::<Vec<_>>(), [("my shot.png", true), ("notes.md", false)]);
        // made with a command, so the log does not say the agent wrote it
        fs::write(work.join("draft.csv"), "x").unwrap();
        fs::write(work.join("old.csv"), "x").unwrap();
        File::options().write(true).open(work.join("old.csv")).unwrap().set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000)).unwrap();
        fs::write(&log, fs::read_to_string(&log).unwrap() + &say("The draft is `draft.csv`, made from old.csv").replacen('{', r#"{"timestamp":"2026-01-01T00:00:00.000Z","#, 1)).unwrap();
        assert_eq!(names(&watch.look_in(&q, &at).shown), ["/draft.csv", "/my shot.png", "/notes.md"]);
        // what it built, and a folder it made. One that was there before is only named
        fs::write(work.join("App.apk"), "x").unwrap();
        fs::create_dir(work.join("inbox")).unwrap();
        fs::write(&log, fs::read_to_string(&log).unwrap() + &say("Install `App.apk`. Reports arrive in the `inbox` folder. See run.mjs")).unwrap();
        let v = watch.look_in(&q, &at);
        assert_eq!((names(&v.shown)[..3].to_vec(), v.shown[0].place, v.shown[2].place), (vec!["/inbox".into(), "/App.apk".into(), "/draft.csv".into()], true, false));
        // a settings file it tells you to fill in, written bare or set apart as code
        fs::write(work.join(".env.local"), "KEY=").unwrap();
        fs::write(&log, fs::read_to_string(&log).unwrap() + &say("Put your key in .env.local, then run it")).unwrap();
        assert_eq!(names(&watch.look_in(&q, &at).shown)[0], "/.env.local");
        // without git, what changed since the chat began is listed
        let plain = dir.join("plain");
        for d in ["src", "node_modules"] { fs::create_dir_all(plain.join(d)).unwrap(); fs::write(plain.join(d).join("made.js"), "x").unwrap() }
        fs::write(plain.join("old.js"), "x").unwrap();
        File::options().write(true).open(plain.join("old.js")).unwrap().set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000)).unwrap();
        assert_eq!(touched(&plain, 1_700_000_000_000), [plain.join("src").join("made.js")]);
        assert!(touched(&plain, 0).is_empty());
        // the same folder through a link
        let link = dir.join("link");
        assert!(Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&work).output().unwrap().status.success());
        fs::write(&log, fs::read_to_string(&log).unwrap().replace(&w, &link.display().to_string().replace('\\', "\\\\"))).unwrap();
        let v = Watch::default().look_in(&Asked { cwd: link.join("src").display().to_string(), ..q.clone() }, &at);
        assert_eq!((names(&v.edited), v.edited[0].added), (vec!["src/a.ts".into()], Some(2)));
        fs::remove_dir(link).unwrap();
        let r = review(&q.cwd).unwrap();
        assert!(r.iter().any(|c| c.name == "a.ts" && c.text == "@@ -0,0 +1,2 @@\n+one\n+two\n"));
        fs::remove_dir_all(dir).unwrap();
    }
}
