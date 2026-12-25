//! The part a person sees. It holds no sessions: those are the keeper's, so closing or losing it ends nothing.
mod about;
mod attach;
mod background;
mod commands;
mod drag;
mod files;
pub mod helpers;
mod left;
mod link;
mod offers;
mod open;
pub(crate) mod outside;
mod recent;
pub mod says;
pub mod schedule;
mod servers;
mod shellrun;
mod addons;
mod browser;
pub mod browse;
pub mod browser_setup;
mod talks;
mod tray;
mod update;
mod tools;
mod undo;
mod upgrade;
mod usage;
mod web;
mod worked;
mod windows;
mod with;
mod with_windows;
pub mod explorer;

use crate::base::{logs::log_of, text::is_chat_id, project::project_of, home::{self, NO_WINDOW}, start::{copy_place, ensure_keeper, older, own_copy, stop_keeper}, types::{Agent, Session, Status}, win, wire::{self, Fault, Heard}};
use link::Link;
use serde_json::{Value, json};
use std::{collections::HashMap, fs, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, Ordering::Relaxed}}, time::Duration};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindow, async_runtime as work};
use tokio::{sync::Notify, time::{sleep, timeout}};
use windows::{Page, Windows, project_key};

/// More than are shown, because those already in shellBay are left out.
const RECENT: usize = 60;
/// How often outside terminals are looked at.
const LOOK: Duration = Duration::from_secs(10);
const WAIT: Duration = Duration::from_secs(10);
/// How much output may wait for a page before the keeper is made to wait too.
const BEHIND: usize = 4_000_000;
/// What a window may ask the keeper to do. Quitting is only in the tray menu.
const ASKS: [&str; 28] = ["browser-allow", "browser-focus", "browser-panel", "showing", "sleep-after", "group-limit", "say", "answer", "set", "stop", "mode", "screen", "resumes", "save-tunnel", "drop-tunnel", "tunnel", "tunnel-sign-in", "create", "reopen", "close", "undo", "rename", "move", "seen", "leave", "forget", "attach", "detach"];
const HISTORY: [&str; 18] = ["printed", "days", "read", "search", "refresh", "moments", "collections", "save-collection", "rename-collection", "add-to-collection", "drop-from-collection", "drop-collection", "storage", "keep", "clean", "save-project", "move", "delete"];
/// Agents that are looked for on this PC. The window has their names.
const AGENTS: [&str; 13] = ["claude", "codex", "copilot", "agy", "gemini", "opencode", "aider", "qwen", "cursor-agent", "crush", "kimi", "droid", "auggie"];
const INSTALL: [(&str, &str); 3] = [("claude", "https://code.claude.com/docs"), ("codex", "https://github.com/openai/codex"), ("copilot", "https://github.com/github/copilot-cli")];

pub struct Shell {
    app: AppHandle, home: PathBuf, windows: Windows, keeper: Link, history: Link, files: files::Watch, tray: OnceLock<tray::Tray>,
    sessions: Mutex<HashMap<String, Session>>,
    /// The last word about port forwards, for windows that open later.
    tunnels: Mutex<Value>,
    /// "ready", "lost" or "version", with the reason.
    state: Mutex<(&'static str, String)>,
    /// One of shellBay's own windows that is being dragged.
    moving: Mutex<Option<String>>,
    restart: Notify, quitting: AtomicBool,
    /// The question before quitting is on screen.
    asking: AtomicBool,
    /// A newer version that is ready to be put in place.
    update: update::Waiting,
    /// Where the keeper runs from.
    keeper_runs: Mutex<String>,
    /// Agents in terminals outside shellBay.
    left: left::Left,
    helpers: helpers::Helpers,
    talks: talks::Talks,
    /// The sessions each window shows, by its label. The keeper is told all of them together, since they share one connection.
    showing: Mutex<HashMap<String, Vec<String>>>,
}
impl Shell {
    /// What every window shows, for the keeper.
    fn showing(&self, label: &str, ids: Option<Vec<String>>) -> Value {
        let mut all = self.showing.lock().unwrap();
        match ids { Some(ids) => { all.insert(label.into(), ids); } None => { all.remove(label); } }
        let mut ids: Vec<&String> = all.values().flatten().collect();
        ids.sort();
        ids.dedup();
        json!({ "ids": ids })
    }
}
fn shell(app: &AppHandle) -> Arc<Shell> { app.state::<Arc<Shell>>().inner().clone() }
fn text(v: Option<&Value>) -> &str { v.and_then(Value::as_str).unwrap_or("") }

pub fn run() {
    let home = home::home();
    let _ = fs::create_dir_all(&home);
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("no threads");
    work::set(runtime.handle().clone());
    let asked: Arc<OnceLock<AppHandle>> = Arc::default();
    let mut args = std::env::args().skip(1);
    let folder = args.next().filter(|a| a == "--open").and_then(|_| explorer::folder_of(&args.next()?));
    if !only_one(&runtime, &home, asked.clone(), folder.as_deref()) { return }
    let at = home.clone();
    let app = tauri::Builder::default().plugin(tauri_plugin_updater::Builder::new().build()).invoke_handler(tauri::generate_handler![ready, took, ask, tell]).setup(move |app| {
        let app = app.handle().clone();
        let s = Arc::new(Shell {
            left: left::Left::read(&at), helpers: helpers::Helpers::default(), talks: talks::Talks::default(), showing: Mutex::default(), windows: Windows::new(app.clone(), &at), app: app.clone(), home: at, files: files::Watch::default(), tray: OnceLock::new(), sessions: Mutex::default(), tunnels: Mutex::default(), moving: Mutex::default(), restart: Notify::new(), quitting: AtomicBool::new(false), asking: AtomicBool::new(false), update: update::Waiting::default(), keeper_runs: Mutex::default(), state: Mutex::new(("lost", String::new())),
            keeper: Link::new("shellBay is still connecting", "The connection to the keeper was lost"), history: Link::new("The history is not available right now", "The history is starting again"),
        });
        app.manage(s.clone());
        let _ = s.tray.set(tray::Tray::start(&app)?);
        let _ = asked.set(app);
        work::spawn(s.clone().keep_connected());
        work::spawn(s.clone().keep_history());
        work::spawn(s.clone().renew_keeper());
        work::spawn(update::watch(s.clone()));
        work::spawn(upgrade::watch(s.clone(), &AGENTS));
        std::thread::spawn({ let s = s.clone(); move || match folder { Some(f) => s.open_folder(&f), None => { s.windows.open(None, None); } } });
        std::thread::spawn({ let s = s.clone(); move || loop { if !s.quitting.load(Relaxed) { s.left.look(s.keeper_pid()) } std::thread::sleep(LOOK) } });
        // while Chrome shows in the side panel, a light look notices Matt moving or closing it, or switching profile from it
        std::thread::spawn({ let s = s.clone(); move || loop {
            if browser::look() { s.windows.all(&browser::state()) }
            if browser::retie().is_some() { work::spawn(retie_browser(s.clone())); }
            std::thread::sleep(Duration::from_millis(500))
        } });
        std::thread::spawn(move || drag::watch(s));
        Ok(())
    }).build(tauri::generate_context!()).expect("the window system did not start");
    // sessions and the tray stay when the last window is closed
    app.run(|_, e| match e {
        RunEvent::ExitRequested { api, code: None, .. } => api.prevent_exit(),
        // Chrome is given back as it was, never closed with shellBay
        RunEvent::Exit => browser::release(),
        _ => {}
    });
}

/// One copy for each home. A second one asks the first to come forward, and ends.
fn only_one(runtime: &tokio::runtime::Runtime, home: &Path, app: Arc<OnceLock<AppHandle>>, folder: Option<&Path>) -> bool {
    runtime.block_on(async {
        let hear = move |h| if let Heard::Said(_, m) = h && m["t"] == "open" {
            let app = app.clone();
            std::thread::spawn(move || {
                // the first copy can still be starting
                let s = shell((0..100).find_map(|_| app.get().or_else(|| { std::thread::sleep(Duration::from_millis(100)); None }))?);
                match m["folder"].as_str().and_then(explorer::folder_of) { Some(f) => s.open_folder(&f), None => s.open(None) }
                Some(())
            });
        };
        if wire::serve(home, "app", hear).is_ok() { return true }
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(u32::MAX); }
        if let Ok(p) = wire::connect(home, "app", |_| {}).await { p.send(&json!({ "t": "open", "folder": folder })); sleep(Duration::from_millis(300)).await }
        false
    })
}

impl Shell {
    async fn keep_connected(self: Arc<Self>) {
        while !self.quitting.load(Relaxed) {
            let s = self.clone();
            match ensure_keeper(&self.home, move |h| s.heard(h)).await {
                Ok(_) => { self.keeper.closed().await; if !self.quitting.load(Relaxed) { self.say_link("lost", "") } }
                Err(Fault::Version) => { self.say_link("version", ""); self.restart.notified().await; let _ = work::spawn_blocking(stop_keeper).await; }
                Err(e) => { self.say_link("lost", match &e { Fault::Auth(t) => t, _ => "" }); sleep(Duration::from_secs(2)).await }
            }
        }
    }
    /// After an update, the keeper of the older version goes on until its last session has ended.
    async fn renew_keeper(self: Arc<Self>) {
        let Some(mine) = copy_place(&self.home).map(|p| p.display().to_string()) else { return };
        loop {
            sleep(Duration::from_secs(5)).await;
            let other = { let k = self.keeper_runs.lock().unwrap(); k.ends_with("shellbay-keeper.exe") && *k != mine };
            if other && !self.list().iter().any(|s| s.open && s.status != Status::Ended) { let _ = self.keeper.ask("retire", json!({}), WAIT).await; }
        }
    }
    async fn keep_history(self: Arc<Self>) {
        // a copy of this version, which the keeper starts the history from
        let made = { let h = self.home.clone(); tokio::task::spawn_blocking(move || own_copy(&h).is_some()).await.unwrap_or(false) };
        let mut renewed = !made;
        loop {
            let s = self.clone();
            // it starts a moment after the keeper does
            let there = wire::connect(&self.home, "history", move |h| if let Some(m) = s.history.heard(h) { s.windows.all(&m) }).await.is_ok();
            if there && !renewed {
                renewed = true;
                let was = fs::read_to_string(self.home.join("history.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["version"].as_str().map(str::to_owned)).unwrap_or_default();
                // one from before this shellBay was installed starts again from it. An old keeper starts the old one again, and that is all.
                if older(&was, env!("CARGO_PKG_VERSION")) { let _ = self.history.ask("renew", json!({}), WAIT).await; }
            }
            if there { self.windows.all(&json!({ "t": "changed" })); self.history.closed().await } else { sleep(Duration::from_millis(200)).await }
        }
    }
    /// Before a Claude chat is continued, brings its file back if Claude deleted it.
    async fn put_back(&self, what: &str, m: &Value) -> Result<(), Value> {
        let chat = match what {
            "create" if text(m.get("command")).starts_with("claude") => text(m.get("chatId")).to_owned(),
            "reopen" => self.session(text(m.get("id"))).filter(|s| s.agent == Agent::Claude && s.started).and_then(|s| s.chat_id).unwrap_or_default(),
            _ => return Ok(()),
        };
        if chat.is_empty() || recent::has_claude(&chat) { return Ok(()) }
        match timeout(Duration::from_secs(20), self.history.ask("put-back", json!({ "chatId": chat }), Duration::from_secs(2))).await {
            Ok(Ok(v)) if v == "gone" => Err(json!({ "message": "Claude deleted this chat, and shellBay has no copy of it", "code": "gone" })),
            _ => Ok(()), // Claude says it itself when it does not know the chat
        }
    }
    fn say_link(&self, state: &'static str, why: &str) {
        *self.state.lock().unwrap() = (state, why.into());
        self.windows.all(&json!({ "t": "link", "state": state, "text": why }));
    }
    fn list(&self) -> Vec<Session> { self.sessions.lock().unwrap().values().cloned().collect() }
    fn session(&self, id: &str) -> Option<Session> { self.sessions.lock().unwrap().get(id).cloned() }
    fn sessions_event(&self) -> Value { let (popped, projects) = self.windows.apart(); json!({ "t": "sessions", "sessions": self.list(), "popped": popped, "projects": projects }) }

    fn heard(self: &Arc<Self>, h: Heard) {
        let Some(m) = self.keeper.heard(h) else { return };
        let tray = self.tray.get();
        match m["t"].as_str().unwrap_or("") {
            "data" | "snapshot" => {
                self.windows.to_owner(&m);
                // the keeper notices that nothing is read, and slows the program down
                let mut waited = 0;
                while self.windows.behind() > BEHIND && waited < 400 { waited += 1; std::thread::sleep(Duration::from_millis(5)) }
                return;
            }
            "sessions" => {
                let all: Vec<Session> = serde_json::from_value(m["sessions"].clone()).unwrap_or_default();
                if let Some(t) = tray { for s in &all { t.changed(self, s, true) } }
                *self.sessions.lock().unwrap() = all.into_iter().map(|s| (s.id.clone(), s)).collect();
                *self.state.lock().unwrap() = ("ready", String::new());
                self.windows.all(&self.sessions_event());
                // a keeper that started again knows nothing of what windows show
                let shown = self.showing("", None);
                if shown["ids"].as_array().is_some_and(|l| !l.is_empty()) { self.keeper.send(&json!({ "t": "showing", "ids": shown["ids"] })) }
                // nor which Chrome window is the panel's
                if let Some(token) = browser::token() { self.keeper.send(&json!({ "t": "browser-panel-open", "token": token })) }
            }
            "keeper" => { *self.keeper_runs.lock().unwrap() = text(m.get("runs")).into(); return }
            "session" => {
                self.windows.all(&m);
                let Ok(s) = serde_json::from_value::<Session>(m["session"].clone()) else { return };
                if !s.open { self.windows.close(&format!("session={}", s.id)) }
                self.sessions.lock().unwrap().insert(s.id.clone(), s.clone());
                if let Some(t) = tray { t.changed(self, &s, false) }
            }
            "gone" => { let id = text(m.get("id")); self.sessions.lock().unwrap().remove(id); self.windows.all(&m); self.windows.close(&format!("session={id}")) }
            what => {
                if what == "tunnels" { *self.tunnels.lock().unwrap() = m.clone() }
                return self.windows.all(&m)
            }
        }
        if let Some(t) = tray { t.draw(&self.app, &self.list()) }
    }

    /// Brings shellBay forward, and shows a session if one is named. Must not be called on the main thread.
    fn open(&self, id: Option<&str>) {
        let s = id.and_then(|id| self.session(id));
        let own = s.as_ref().and_then(|s| self.windows.has(&format!("session={}", s.id)));
        if let Some(l) = own { return self.windows.front(&l) }
        let listing = s.as_ref().map(|s| format!("project={}", project_key(&s.project_root))).filter(|o| self.windows.has(o).is_some());
        if let (Some(l), Some(s)) = (self.windows.open(listing, None), s) { self.windows.tell(&l, &json!({ "t": "show", "id": s.id })) }
    }

    /// Shows a project in its own window if it has one. The page knows what to do when nothing runs there yet.
    fn open_folder(&self, folder: &Path) {
        let root = project_of(folder).1;
        let own = Some(format!("project={}", project_key(&root))).filter(|o| self.windows.has(o).is_some());
        if let Some(l) = self.windows.open(own, None) { self.windows.tell(&l, &json!({ "t": "folder", "folder": folder, "root": root })) }
    }

    fn quit(&self) {
        if self.asking.swap(true, Relaxed) { return }
        if self.sure() { self.end() }
        self.asking.store(false, Relaxed);
    }
    /// Asks first when something would be cut off.
    fn sure(&self) -> bool {
        let busy: Vec<Session> = self.list().into_iter().filter(|s| s.open && matches!(s.status, Status::Working | Status::NeedsYou | Status::Running | Status::Quiet)).collect();
        if !busy.is_empty() {
            let mut list = busy.iter().take(8).map(|s| format!("• {}", s.title)).collect::<Vec<_>>().join("\n");
            if busy.len() > 8 { list += &format!("\nand {} more", busy.len() - 8) }
            let what = if busy.len() == 1 { "this session".into() } else { format!("these {} sessions", busy.len()) };
            let yes = "Quit and end them";
            let said = rfd::MessageDialog::new().set_level(rfd::MessageLevel::Warning).set_title("shellBay").set_description(format!("Quit and end {what}?\n\n{list}\n\nClosing the window instead keeps them running.")).set_buttons(rfd::MessageButtons::OkCancelCustom(yes.into(), "Cancel".into())).show();
            return matches!(said, rfd::MessageDialogResult::Ok) || said == rfd::MessageDialogResult::Custom(yes.into());
        }
        true
    }
    fn end(&self) {
        if !self.keeper.connected() && self.keeper_pid().is_some_and(|p| win::started(p).is_some()) {
            let yes = "Close shellBay";
            let said = rfd::MessageDialog::new().set_level(rfd::MessageLevel::Warning).set_title("shellBay").set_description("shellBay is not connected to your sessions right now, so it cannot end them. They will keep running.").set_buttons(rfd::MessageButtons::OkCancelCustom(yes.into(), "Cancel".into())).show();
            if !matches!(said, rfd::MessageDialogResult::Ok) && said != rfd::MessageDialogResult::Custom(yes.into()) { return }
        }
        self.quitting.store(true, Relaxed);
        self.left.stop();
        self.keeper.send(&json!({ "t": "quit" }));
        work::block_on(async { let _ = timeout(Duration::from_secs(8), self.keeper.closed()).await; });
        self.app.exit(0);
    }

    fn pop_out(&self, own: String, at: Option<&Value>, scale: f64) {
        let at = at.and_then(|a| Some(((a["x"].as_f64()? * scale) as i32, (a["y"].as_f64()? * scale) as i32)));
        self.windows.open(Some(own), at);
    }
    /// A session on this PC. The files of one on a server are not here.
    fn here(&self, id: &str) -> Option<Session> { self.session(id).filter(|s| s.remote.is_none()) }
    /// The folder of a session, or a project's folder itself.
    fn folder_at(&self, of: &str) -> Option<PathBuf> { self.here(of).map(|s| s.cwd.into()).or_else(|| explorer::folder_of(of)) }
    fn target(&self, id: Option<&Value>, name: Option<&Value>) -> Option<PathBuf> { open::target_of(&self.folder_at(text(id))?.display().to_string(), name?.as_str()?) }
    fn keeper_age(&self) -> Value {
        let runs = self.keeper_runs.lock().unwrap().clone();
        // it runs from a copy in a folder named after its version, such as keeper\0.2.6-131ba00-6b232c08
        let version = std::env::var("SHELLBAY_KEEPER_VERSION").ok().filter(|v| !v.is_empty()) // tests stand in for an older one
            .or_else(|| crate::base::start::copy_version(&runs)).unwrap_or_default();
        json!({ "version": version, "old": !version.is_empty() && older(&version, env!("CARGO_PKG_VERSION")) })
    }
    fn keeper_pid(&self) -> Option<u32> { serde_json::from_str::<Value>(&fs::read_to_string(self.home.join("keeper.json")).ok()?).ok()?["pid"].as_u64().map(|p| p as u32) }

    // ---- small settings
    fn keys(&self) -> Value { fs::read_to_string(self.home.join("shortcuts.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).filter(Value::is_object).unwrap_or_else(|| json!({})) }
    fn last_folder(&self) -> String { fs::read_to_string(self.home.join("last-folder.txt")).ok().filter(|f| Path::new(f).is_dir()).unwrap_or_else(|| home::user_folder().display().to_string()) }
}

// ---- requests from windows. Only shellBay's own page can send them, and every value is checked.

#[tauri::command]
fn ready(window: WebviewWindow, app: AppHandle, events: Page) {
    if window.label().starts_with(web::LABEL) { return }
    let s = shell(&app);
    let (state, why) = s.state.lock().unwrap().clone();
    let mut first = vec![json!({ "t": "link", "state": state, "text": why })];
    if state == "ready" { first.push(s.sessions_event()); first.push(s.tunnels.lock().unwrap().clone()) }
    if let Some(v) = s.update.version() { first.push(json!({ "t": "update", "version": v })) }
    s.windows.ready(window.label(), events, first);
}
/// The page has shown the last group of events.
#[tauri::command]
fn took(window: WebviewWindow, app: AppHandle) { shell(&app).windows.took(window.label()) }

/// Things that need no answer. They are done in the order they were sent.
#[tauri::command]
fn tell(window: WebviewWindow, app: AppHandle, name: String, args: Vec<Value>) {
    if window.label().starts_with(web::LABEL) { return } // Tauri refuses a website already
    let (s, label, scale) = (shell(&app), window.label().to_owned(), window.scale_factor().unwrap_or(1.));
    let (a, b) = (args.first(), args.get(1));
    match name.as_str() {
        "write" => if let (Some(id), Some(data)) = (a.and_then(Value::as_str), b.and_then(Value::as_str)) { s.keeper.send(&json!({ "t": "write", "id": id, "data": data })) },
        "resize" => if let (Some(id), Some(c), Some(r)) = (a.and_then(Value::as_str), b.and_then(Value::as_u64), args.get(2).and_then(Value::as_u64)) { s.keeper.send(&json!({ "t": "resize", "id": id, "cols": c, "rows": r })) },
        "copy" => if let Some(t) = a.and_then(Value::as_str) { let _ = arboard::Clipboard::new().and_then(|mut c| c.set_text(t)); },
        "window" => { let _ = match text(a) { "smallest" => window.minimize(), "largest" => if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() }, "close" => window.close(), "front" => { s.windows.front(&label); Ok(()) }, _ => Ok(()) }; }
        "restartKeeper" => if s.state.lock().unwrap().0 == "version" { s.restart.notify_one() },
        // ends the sessions and the older keeper. A new one starts, and the chats go on by themselves.
        // the window has asked first, and named the sessions that stop
        "renewKeeper" => s.keeper.send(&json!({ "t": "quit" })),
        "browserAdd" => if let Some(exe) = crate::base::chrome::chrome_exe() {
            let _ = Command::new(exe).creation_flags(NO_WINDOW).arg(format!("--profile-directory={}", text(a))).arg(format!("https://chromewebstore.google.com/detail/{}", crate::base::chrome::EXTENSION_ID)).spawn();
        },
        "browserPlace" => if let (Ok(h), Ok(at)) = (window.hwnd(), window.inner_position()) {
            let n = |i: usize| args.get(i).and_then(Value::as_f64).unwrap_or(0.);
            if browser::place(h.0 as isize, (at.x, at.y), scale, [n(0), n(1), n(2), n(3)], args.get(4) == Some(&Value::Bool(true))) { s.windows.all(&browser::state()) }
        },
        "openLink" => open::browse(text(a)),
        "installPage" => if let Some((_, url)) = INSTALL.iter().find(|i| i.0 == text(a)) { open::browse(url) },
        // opening a window waits for this thread, so it cannot be done on it
        _ => { std::thread::spawn(move || s.later(&name, &args, &label, scale)); }
    }
}
impl Shell {
    fn later(&self, name: &str, args: &[Value], _label: &str, scale: f64) {
        let (a, b) = (args.first(), args.get(1));
        match name {
            "openFile" => if let Some(f) = self.target(a, b).filter(|f| f.is_file()) { open::look_at(&f) },
            "openFolder" => if let Some(f) = explorer::folder_of(text(a)) { open::folder(&f) },
            "openKeys" => {
                let file = self.home.join("shortcuts.json");
                if !file.exists() && let Some(d) = a.filter(|d| d.is_object()) { let _ = fs::write(&file, serde_json::to_string_pretty(d).unwrap_or_default()); }
                open::look_at(&file)
            }
            "popOut" => if self.session(text(a)).is_some_and(|s| s.open) { self.pop_out(format!("session={}", text(a)), b, scale) },
            "popProject" => { let key = project_key(text(a)); if self.list().iter().any(|s| s.open && project_key(&s.project_root) == key) { self.pop_out(format!("project={key}"), b, scale) } }
            "putBack" => self.windows.close(text(a)),
            "installUpdate" => { let s = shell(&self.app); tauri::async_runtime::spawn(async move { update::latest(s).await }); }
            _ => {}
        }
    }
}

/// Those whose folder is still there. One on another PC is not looked at, because that can take long when it is off.
fn still_there(all: &Value) -> Vec<Value> {
    let mut known = std::collections::HashMap::new();
    all.as_array().into_iter().flatten().filter(|p| { let root = text(p.get("root")); *known.entry(root.to_lowercase()).or_insert_with(|| root.starts_with(r"\\") || root.starts_with("ssh://") || Path::new(root).is_dir()) }).cloned().collect()
}
async fn slow<T: serde::Serialize + Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<Value, Value> { work::spawn_blocking(f).await.map(|v| json!(v)).map_err(|_| json!({ "message": "That did not work" })) }

/// The answer of something that can fail, or what went wrong.
fn said(r: Result<Value, Value>) -> Result<Value, Value> { let mut v = r?; match v.get("Err") { Some(e) => Err(json!({ "message": e })), None => Ok(v["Ok"].take()) } }

/// Things that have an answer.
#[tauri::command]
async fn ask(window: WebviewWindow, app: AppHandle, name: String, mut args: Vec<Value>) -> Result<Value, Value> {
    let (s, label) = (shell(&app), window.label().to_owned());
    let no = || Err(json!({ "message": "Not allowed", "code": "refused" }));
    if label.starts_with(web::LABEL) { return no() }
    args.resize(args.len().max(3), Value::Null);
    let id = args[0].as_str().unwrap_or("").to_owned();
    match name.as_str() {
        "info" => slow(move || json!({ "home": s.home, "folder": s.last_folder(), "build": win::build(), "version": env!("CARGO_PKG_VERSION"), "shells": outside::shown(), "keys": s.keys(), "popped": s.windows.holds(&label, "session="), "project": s.windows.holds(&label, "project=") })).await,
        "installed" => slow(|| {
            let found = Command::new("where.exe").args(AGENTS).stderr(Stdio::null()).creation_flags(NO_WINDOW).output().map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase()).unwrap_or_default();
            let there: std::collections::HashSet<&str> = found.lines().filter_map(|l| std::path::Path::new(l.trim()).file_stem()?.to_str()).collect();
            json!(AGENTS.iter().map(|a| (*a, there.contains(a))).collect::<HashMap<_, _>>())
        }).await,
        "agentUpdates" => slow(move || if args[0] == true { let l = upgrade::look(&AGENTS); s.windows.all(&json!({ "t": "agents", "list": l })); l } else { upgrade::known() }).await,
        "updateAgent" => said(slow(move || { let r = upgrade::update(&id); s.windows.all(&json!({ "t": "agents", "list": upgrade::known() })); r }).await),
        "agentAuto" => slow(move || { if let Some(on) = args[0].as_bool() { upgrade::set_auto(&s.home, on); } upgrade::auto(&s.home) }).await,
        "elsewhere" => slow(recent::elsewhere).await,
        "outside" => slow(move || outside::list(s.keeper_pid())).await,
        "background" => slow(move || background::list(&args[0].as_array().into_iter().flatten().filter_map(Value::as_str).take(200).map(str::to_owned).collect::<Vec<_>>(), s.keeper_pid())).await,
        "stopProgram" => slow(move || serde_json::from_value(args[0].clone()).is_ok_and(|w| background::stop(&w, s.keeper_pid()))).await,
        "says" => slow(move || says::of(args[0].as_u64()?.try_into().ok()?, args[1].as_str()?)).await,
        "portAddress" => slow(move || background::address(args[0].as_str()?, args[1].as_u64()?.try_into().ok()?)).await,
        "accounts" => slow(|| home::homes().names()).await,
        "signedIn" => slow(|| home::homes().signed_in()).await,
        "addAccount" => slow(move || home::homes().add_account(&id).map(|_| home::homes().names())).await.and_then(|v| v.get("Ok").cloned().ok_or_else(|| json!({ "message": v["Err"] }))),
        "shells" => slow(move || outside::shells(&args[0].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>(), s.keeper_pid())).await,
        "closeEmpty" => slow(move || {
            std::thread::sleep(Duration::from_millis(500)); // a shell needs a moment to notice that its program ended
            let of: Vec<_> = args[0].as_array().into_iter().flatten().filter_map(|x| Some((x["pid"].as_u64()? as u32, x["began"].as_str()?.parse().ok()?))).collect();
            outside::close_empty(&of, s.keeper_pid())
        }).await,
        "showWindow" => slow(move || args[0].as_u64().is_some_and(|p| outside::show(p as u32, s.keeper_pid()))).await,
        "servers" => slow(servers::hosts).await,
        "shellRun" => {
            let (cwd, command) = (args[1].as_str().unwrap_or("").to_owned(), args[2].as_str().unwrap_or("").to_owned());
            // one that cannot start says why, where its output would be
            slow(move || shellrun::run(&id, &cwd, &command).unwrap_or_else(|e| json!({ "out": e, "code": null }))).await
        }
        "shellStop" => slow(move || shellrun::stop(&id)).await,
        "addons" => slow(addons::list).await,
        "browserProfiles" => slow(crate::base::chrome::profiles).await,
        "browserSetting" => {
            let (home, s2) = (s.home.clone(), s.clone());
            slow(move || {
                if let Some(on) = args[0].as_bool() {
                    if let Err(e) = browser_setup::set(&home, on) { return json!({ "error": e }) }
                    if !on { browser::release() }
                    // every window shows or hides its Browser tab
                    s2.windows.all(&json!({ "t": "browserOn", "on": browser_setup::on(&home) }));
                }
                json!(browser_setup::on(&home))
            }).await
        }
        "browserState" => Ok(browser::state()),
        "browserOpen" => {
            let token = s.keeper.ask("browser-panel-open", json!({}), WAIT).await?["token"].as_str().unwrap_or("").to_owned();
            let owner = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
            let (s2, profile) = (s.clone(), id.clone());
            let opened = slow(move || browser::open(&profile, &token, owner, &|v| s2.windows.all(&v)).err()).await?;
            if let Some(e) = opened.as_str() { return Err(json!({ "message": e })) }
            // the extension reports the window from the start page; without it in that profile, nothing comes
            let end = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                if !s.keeper.ask("browser-panel", json!({}), WAIT).await?.is_null() { break }
                if std::time::Instant::now() > end { browser::no_extension(); s.windows.all(&browser::state()); break }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            Ok(browser::state())
        }
        "browserPopOut" => { browser::pop_out(); s.windows.all(&browser::state()); Ok(browser::state()) }
        "browserBack" => { browser::back(); s.windows.all(&browser::state()); Ok(browser::state()) }
        "browserRelease" => { browser::release(); s.windows.all(&browser::state()); Ok(browser::state()) }
        "addonInstall" => slow(move || addons::install(&id).unwrap_or_else(|e| json!({ "error": e }))).await,
        "serverLook" => slow(move || servers::look(&id)).await,
        "cut" => slow(move || s.left.cut()).await,
        "dropCut" => slow(move || s.left.forget(&args[0].as_array().into_iter().flatten().filter_map(|c| c.as_str()).collect::<Vec<_>>())).await,
        "inExplorer" => slow(move || { if let Some(on) = args[0].as_bool() { explorer::set(on) } explorer::on() }).await,
        "withWindows" => slow(move || { if let Some(on) = args[0].as_bool() { with_windows::set(on) } with_windows::on() }).await,
        "recent" => {
            let mut chats = work::spawn_blocking(|| recent::recent(RECENT)).await.unwrap_or_default();
            // the history knows more about which ones scripts started, but the list does not wait for it
            let ids: Vec<_> = chats.iter().map(|c| c.chat_id.clone()).collect();
            if let Ok(Ok(known)) = timeout(Duration::from_millis(400), s.history.ask("automated", json!({ "ids": ids }), WAIT)).await {
                for c in &mut chats { c.auto = known.as_array().is_some_and(|k| k.iter().any(|k| *k == c.chat_id)) }
                chats.retain(|c| !c.auto || c.is_open()); // one that is open now is something to know about
            }
            Ok(json!(chats))
        }
        "ask" => {
            let m = Some(args[1].take()).filter(Value::is_object).unwrap_or_else(|| json!({}));
            let session = text(m.get("id")).to_owned();
            if !ASKS.contains(&id.as_str()) { return no() }
            if id == "attach" { s.windows.own(&session, &label) }
            let m = if id == "showing" { s.showing(&label, Some(m["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect())) } else { m };
            if id == "detach" && !s.windows.disown(&session, &label) { return Ok(Value::Null) }
            s.put_back(&id, &m).await?;
            let folder = (id == "create" && !m["server"].is_string()).then(|| text(m.get("cwd")).to_owned());
            let a = s.keeper.ask(&id, m, WAIT).await?;
            if let Some(f) = folder { let _ = fs::write(s.home.join("last-folder.txt"), f); }
            Ok(a)
        }
        "history" => if HISTORY.contains(&id.as_str()) { s.history.ask(&id, Some(args[1].take()).filter(Value::is_object).unwrap_or_else(|| json!({})), Duration::from_secs(if id == "move" { 3600 } else { 60 })).await } else { no() },
        "projects" => {
            let all = s.history.ask("folders", json!({}), WAIT).await?;
            slow(move || still_there(&all)).await
        }
        // the last few chats of each project
        "latest" => {
            let all = s.history.ask("latest", Some(args[0].take()).filter(Value::is_object).unwrap_or_else(|| json!({})), WAIT).await?;
            slow(move || still_there(&all)).await
        }
        "pickFolder" => {
            let d = rfd::FileDialog::new().set_title("Choose a folder").set_parent(&window);
            let d = if Path::new(&id).is_dir() { d.set_directory(&id) } else { d };
            slow(move || d.pick_folder()).await
        }
        "site" => {
            let (site, w) = (text(args.get(1)).to_owned(), window.clone());
            match id.as_str() {
                "show" => { let (home, q) = (s.home.clone(), text(args.get(2)).to_owned()); return tauri::async_runtime::spawn_blocking(move || web::show(&w, &home, &site, &q)).await.map_err(|e| e.to_string()).and_then(|r| r).map(|_| Value::Null).map_err(|e| json!({ "message": e })) }
                "place" => web::place(&w, &site, serde_json::from_value(args[2].take()).ok()),
                "go" => web::go(&w, &site, text(args.get(2))),
                "close" => web::close(&app, &site),
                _ => return no(),
            }
            Ok(Value::Null)
        }
        "keepFile" => said(slow(move || attach::keep(&home::home().join("attached"), &id, args[1].as_str().unwrap_or(""))).await),
        "copiedFiles" => slow(attach::copied).await,
        "picture" => slow(move || attach::picture(Path::new(&id))).await,
        "pickFiles" => {
            let d = rfd::FileDialog::new().set_title("Choose files to name in your message").set_parent(&window);
            let d = if Path::new(&id).is_dir() { d.set_directory(&id) } else { d };
            slow(move || d.pick_files().unwrap_or_default()).await
        }
        "offers" => slow(move || { let q = s.here(&id)?; offers::offers(q.agent, Path::new(&q.cwd), q.account.as_deref()) }).await,
        "findFiles" => slow(move || s.here(&id).map_or_else(Vec::new, |q| offers::find(Path::new(&q.cwd), args[1].as_str().unwrap_or("")))).await,
        "forkChat" => said(slow(move || { let q = s.here(&id).ok_or("That session is gone")?; offers::fork(q.agent, q.chat_id.as_deref().filter(|c| is_chat_id(c)).ok_or("This session has no chat yet")?, args[1].as_i64().unwrap_or(0)) }).await),
        "filesExist" => slow(move || args[1].as_array().into_iter().flatten().take(50).map(|n| s.target(args.first(), Some(n)).is_some_and(|f| f.is_file())).collect::<Vec<_>>()).await,
        "files" => slow(move || { let q = s.here(&id)?; Some(s.files.look(&files::Asked { agent: q.agent, chat: q.chat_id, cwd: q.cwd })) }).await,
        "helpers" => slow(move || {
            let ids: Vec<_> = args[0].as_array().into_iter().flatten().filter_map(Value::as_str).take(60).map(str::to_owned).collect();
            ids.into_iter().filter_map(|id| { let q = s.here(&id)?; let all = s.helpers.of(q.agent, q.chat_id.as_deref()?); (!all.is_empty()).then_some((id, all)) }).collect::<HashMap<_, _>>()
        }).await,
        "schedule" => said(slow(schedule::list).await),
        "saveTask" => said(slow(move || schedule::save(&args[0])).await),
        "dropTask" => said(slow(move || schedule::drop(&id)).await),
        "turnTask" => said(slow(move || schedule::turn(&id, args[1] == true)).await),
        "runTask" => said(slow(move || schedule::run_now(&id)).await),
        "talks" => slow(move || s.talks.among(&args[0].as_array().into_iter().flatten().filter_map(Value::as_str).take(100).map(str::to_owned).collect::<Vec<_>>())).await,
        "worked" => slow(worked::worked).await,
        "used" => slow(move || { let q = s.here(&id)?; s.files.used(&files::Asked { agent: q.agent, chat: q.chat_id, cwd: q.cwd }) }).await,
        "load" => {
            let pid = s.keeper.ask("process", json!({ "id": id }), WAIT).await?;
            slow(move || win::load(pid.as_u64()? as u32)).await
        }
        "output" => s.keeper.ask("output", json!({ "id": id }), WAIT).await,
        "view" => slow(move || s.target(args.first(), args.get(1)).map_or_else(|| Err("That file cannot be opened from here".into()), |f| open::view(&f, args[2] == true)).err()).await,
        "programs" => slow(move || s.target(args.first(), args.get(1)).map_or_else(Vec::new, |f| with::programs(&f))).await,
        "openWith" => slow(move || s.target(args.first(), args.get(1)).map_or_else(|| Err("That file cannot be opened from here".into()), |f| with::open_with(&f, args.get(2).and_then(Value::as_str))).err()).await,
        "transcript" => slow(move || { let (agent, chat) = (serde_json::from_value(args[0].clone()).ok()?, args[1].as_str().filter(|c| is_chat_id(c))?); log_of(agent, chat, &home::homes()) }).await,
        "tools" => said(slow(move || { let q = s.here(&id).ok_or("That session is gone")?; let homes = home::homes(); let of = match q.account.as_deref() { Some(a) => Some(homes.of_account(a).ok_or("That Claude account is not there anymore")?.clone()), None => None }; tools::tools(q.agent, Path::new(&q.cwd), of.as_deref()) }).await),
        "undoChange" => said(slow(move || { let f = s.target(args.first(), args.get(1)).ok_or("That file cannot be changed from here")?; undo::undo(&f, &args[2]) }).await),
        "reveal" => slow(move || match s.target(args.first(), args.get(1)).filter(|f| f.exists()) { Some(f) => { open::reveal(&f); None } None => Some("That file is not there anymore") }).await,
        "review" => work::spawn_blocking(move || files::review(&s.folder_at(&id).ok_or("That folder is gone")?.display().to_string())).await.map_err(|_| "The comparison could not be made".to_owned()).flatten().map(|r| json!(r)).map_err(|e| json!({ "message": e })),
        // the version that holds the sessions, when it is older than this one
        "keeperAge" => Ok(s.keeper_age()),
        "checkUpdate" => update::look(&s).await.map(|v| json!(v)).map_err(|e| json!({ "message": e })),
        "about" => slow(move || explorer::folder_of(&id).map(|f| about::about(&f, &s.home))).await,
        "note" => slow(move || about::note(&s.home, &id, args[1].as_str().unwrap_or("")).is_ok()).await,
        "paste" => slow(|| arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default()).await,
        _ => no(),
    }
}

/// The panel took over a window of another profile: the keeper learns which window it is from a start page opened in it, which closes itself.
/// Chrome opens a page as a tab in the window of that profile Matt used last, which is the one just taken.
async fn retie_browser(s: Arc<Shell>) {
    let Some(profile) = crate::base::chrome::profiles().into_iter().next().map(|p| p.dir) else { return };
    let Ok(r) = s.keeper.ask("browser-panel-open", json!({}), WAIT).await else { return };
    let token = r["token"].as_str().unwrap_or("").to_owned();
    browser::retied(&profile, &token);
    s.windows.all(&browser::state());
    if let Some(exe) = crate::base::chrome::chrome_exe() {
        let _ = Command::new(exe).creation_flags(NO_WINDOW).arg(format!("--profile-directory={profile}")).arg(format!("chrome-extension://{}/start.html#{token}.close", crate::base::chrome::EXTENSION_ID)).spawn();
    }
}
