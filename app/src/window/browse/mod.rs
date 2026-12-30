//! The browser built into shellBay: each tab is a WebView2 child window inside a shellBay window, with its own data folder,
//! so its sign-ins are its own. Agents reach it through the window's pipe and the keeper's checks; the person uses it like any browser.
pub mod commands;

use super::windows::Box2;
use crate::base::wire::{self, Heard, Peer};
use commands::{Commands, Fut, TabId, TabInfo, Tabs};
use serde_json::{Value, json};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex, OnceLock, atomic::{AtomicU32, AtomicU64, Ordering::{Relaxed, SeqCst}}}, time::{Duration, Instant}};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, webview::{DownloadEvent, NewWindowResponse, PageLoadEvent}};
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

/// Every browser tab's window has a label that begins like this. Nothing of shellBay listens to one.
pub const LABEL: &str = "browser-";
/// How long one DevTools call may take before it counts as failed.
const CALL: Duration = Duration::from_secs(30);
/// Where tabs are drawn while none is placed yet.
const FIRST: Box2 = Box2 { x: 0, y: 0, width: 1024, height: 768 };
/// WebView2 stops painting a view it thinks can't be seen, and then pictures of it never come. A tab not showing is kept off to the side, so these keep it painting.
const ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling";
const OWN_PAGES: [&str; 4] = ["chrome", "edge", "devtools", "chrome-extension"];

/// A web page. chat is the chat it belongs to, whose side panel shows it; by_agent says its agent opened it, not the person.
#[derive(Clone)]
struct Tab { id: TabId, chat: Option<String>, by_agent: bool, label: String, parent: String, hwnd: isize, title: String, url: String, loading: bool }

struct Browser {
    app: AppHandle,
    data: PathBuf,
    tabs: Mutex<Vec<Tab>>,
    showing: Mutex<Option<TabId>>,
    /// Each report of the tabs has a number, taken before they are read, and the last one told.
    reports: AtomicU64,
    told: Mutex<u64>,
    /// The shellBay window that last showed the browser, and where in it, in real pixels.
    at: Mutex<(Option<String>, Option<Box2>)>,
    /// The shellBay window the browser popped out into, while it is out.
    popped: Mutex<Option<String>>,
    /// The last window that showed the browser in its side panel, where it goes back to.
    panel: Mutex<Option<String>>,
    /// The chat whose side panel shows the browser, whose tabs come forward.
    looking: Mutex<Option<String>>,
    /// The tab each chat last had in front, which comes back when the person looks at that chat again.
    fronts: Mutex<HashMap<String, TabId>>,
    download: Mutex<Option<(String, String)>>,
    /// A picture of the showing tab, shown in its place while a menu or dialog lies over it.
    still: Mutex<Option<String>>,
    commands: Commands,
    next: AtomicU32,
    tell: Box<dyn Fn(Value) + Send + Sync>,
    names: Box<dyn Fn(&str) -> Option<String> + Send + Sync>,
}

static BROWSER: OnceLock<Arc<Browser>> = OnceLock::new();

/// Starts the browser in this window process: its pipe, and telling the keeper it is the browser, again each time the keeper comes back.
/// tell sends a state to every window; names gives a chat's title.
pub fn start(app: &AppHandle, home: &Path, tell: impl Fn(Value) + Send + Sync + 'static, names: impl Fn(&str) -> Option<String> + Send + Sync + 'static) {
    let b = Arc::new(Browser { app: app.clone(), data: home.join("browser"), tabs: Mutex::default(), showing: Mutex::default(), reports: AtomicU64::new(0), told: Mutex::new(0), at: Mutex::default(), looking: Mutex::default(), fronts: Mutex::default(), popped: Mutex::default(), panel: Mutex::default(), download: Mutex::default(), still: Mutex::default(), commands: Commands::new(), next: AtomicU32::new(1), tell: Box::new(tell), names: Box::new(names) });
    if BROWSER.set(b.clone()).is_err() { return }
    let home = home.to_owned();
    tauri::async_runtime::spawn(async move {
        let pipe = format!("browser-{}", std::process::id());
        let peers: Arc<Mutex<HashMap<u64, Peer>>> = Arc::default();
        let (p2, b2) = (peers.clone(), b.clone());
        let heard = move |h: Heard| match h {
            Heard::Joined(p) => { p2.lock().unwrap().insert(p.id, p); }
            Heard::Left(id) => { p2.lock().unwrap().remove(&id); }
            Heard::Said(peer, m) => {
                let (p3, b3) = (p2.clone(), b2.clone());
                tokio::spawn(async move {
                    let r = b3.commands.run(&*b3, &m).await;
                    b3.changed();
                    if let Some(p) = p3.lock().unwrap().get(&peer) {
                        p.send(&match r { Ok(v) => json!({ "re": m["re"], "result": v }), Err(e) => json!({ "re": m["re"], "error": e, "code": "refused" }) });
                    }
                });
            }
        };
        if wire::serve(&home, &pipe, heard).is_err() { return }
        keep_keeper(home, pipe, b).await
    });
}

/// Tells the keeper this window is the browser, and does what it asks: a chat's turn ended, or its tab should come forward.
async fn keep_keeper(home: PathBuf, pipe: String, b: Arc<Browser>) {
    let mut fails = 0u32;
    loop {
        let (gone, mut left) = tokio::sync::mpsc::unbounded_channel();
        let b2 = b.clone();
        let heard = move |h| match h {
            Heard::Left(_) => { let _ = gone.send(()); }
            Heard::Said(_, m) if m["t"] == "browser-cmd" => {
                let chat = m["chat"].as_str().unwrap_or_default();
                match m["cmd"].as_str() { Some("release") => b2.commands.release(chat), Some("focus") => b2.focus(chat), _ => {} }
                b2.changed();
            }
            _ => {}
        };
        match wire::connect(&home, "", heard).await {
            Ok(k) => { fails = 0; k.send(&json!({ "t": "browser-host", "pipe": pipe })); let _ = left.recv().await; }
            Err(_) => { fails += 1; tokio::time::sleep(Duration::from_secs((1u64 << fails.saturating_sub(1).min(3)).min(5))).await }
        }
    }
}

/// The browser's tabs and what shows, for the side panel. Sent to every window on each change.
pub fn state() -> Value { BROWSER.get().map_or_else(|| json!({ "t": "browser", "tabs": [], "showing": null, "shown": false, "download": null, "still": null, "popped": false, "search": search(), "window": null, "looking": null }), |b| b.state()) }

/// The browser popped out into this window. Only it shows the tabs until it closes.
pub fn popped_into(label: &str) { if let Some(b) = BROWSER.get() { *b.popped.lock().unwrap() = Some(label.to_owned()); b.changed() } }

/// A shellBay window is closing. Tabs it holds move to another window first, since Windows takes child windows away with their parent:
/// the one that last showed the browser in its panel, or any other. With none left they go with it.
pub fn leaving(label: &str) {
    let Some(b) = BROWSER.get() else { return };
    let was_popped = b.popped.lock().unwrap().as_deref() == Some(label);
    if was_popped { *b.popped.lock().unwrap() = None }
    if b.tabs.lock().unwrap().iter().any(|t| t.parent == label) {
        let panel = b.panel.lock().unwrap().clone().filter(|l| l != label).and_then(|l| b.app.get_webview_window(&l));
        let to = panel.or_else(|| b.windows().into_iter().find(|w| w.label() != label));
        if let Some(w) = to && let Ok(h) = w.hwnd() {
            let moving: Vec<isize> = b.tabs.lock().unwrap().iter_mut().filter(|t| t.parent == label).map(|t| { t.parent = w.label().to_owned(); t.hwnd }).collect();
            for hwnd in moving { unsafe { SetParent(hwnd as HWND, h.0 as HWND); } }
            *b.at.lock().unwrap() = (Some(w.label().to_owned()), None);
            b.lay();
        } else {
            // no window left: Windows takes the tabs with this one
            b.tabs.lock().unwrap().retain(|t| t.parent != label);
            *b.showing.lock().unwrap() = None;
        }
    }
    b.changed();
}

/// Where the address bar sends words that aren't an address. Tests use a server of their own.
fn search() -> String { std::env::var("SHELLBAY_SEARCH").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "https://www.google.com/search?q=".into()) }

/// Where the showing tab goes in this window, in real pixels, or None for out of sight. Tabs held by another window move here.
pub fn place(window: &WebviewWindow, at: Option<Box2>) {
    let Some(b) = BROWSER.get() else { return };
    let Ok(parent) = window.hwnd().map(|h| h.0 as isize) else { return };
    let holder = b.at.lock().unwrap().0.clone().filter(|l| b.app.get_webview_window(l).is_some());
    if !takes(window.label(), holder.as_deref(), at.filter(|a| a.width > 0 && a.height > 0)) { return }
    // while the browser is out in its own window, a side panel doesn't take it back
    if b.popped.lock().unwrap().as_deref().is_some_and(|l| l != window.label() && b.app.get_webview_window(l).is_some()) { return }
    if b.popped.lock().unwrap().as_deref() != Some(window.label()) { *b.panel.lock().unwrap() = Some(window.label().to_owned()) }
    let at = at.filter(|a| a.width > 0 && a.height > 0);
    let back = at.is_some() && b.at.lock().unwrap().1.is_none();
    *b.at.lock().unwrap() = (Some(window.label().to_owned()), at);
    // the page itself is back in its place, so its picture goes
    if at.is_some() { b.still.lock().unwrap().take(); }
    let moving: Vec<isize> = b.tabs.lock().unwrap().iter_mut().filter(|t| t.parent != window.label()).map(|t| { t.parent = window.label().to_owned(); t.hwnd }).collect();
    for hwnd in moving { unsafe { SetParent(hwnd as HWND, parent as HWND); } }
    b.lay();
    if back { b.changed() }
}

/// The keeper forgot a chat, so the web pages that were its own close, but for one another chat's agent uses.
pub fn forgotten(chat: &str) {
    let Some(b) = BROWSER.get() else { return };
    b.commands.forget(chat);
    b.fronts.lock().unwrap().remove(chat);
    let own: Vec<TabId> = b.tabs.lock().unwrap().iter().filter(|t| t.chat.as_deref() == Some(chat)).map(|t| t.id).collect();
    for id in own.into_iter().filter(|id| b.commands.users(*id).is_empty()) { b.close(id) }
    b.changed();
}

/// What the person does in the browser's bar: "new" [address] for the chat on screen, "new-for" chat, "show" id, "close" id, "go" address, "back", "forward", "reload",
/// "stop-agent" id, "show-download", "look" chat, "still". Must not be called on the main thread.
pub fn act(window: &WebviewWindow, what: &str, arg: &str) {
    let Some(b) = BROWSER.get().cloned() else { return };
    if b.at.lock().unwrap().0.is_none() { b.at.lock().unwrap().0 = Some(window.label().to_owned()) }
    let id = arg.parse::<TabId>().ok();
    let showing = *b.showing.lock().unwrap();
    let web = |t: Option<TabId>| t.and_then(|t| b.tab(t)).and_then(|t| b.app.get_webview_window(&t.label));
    match what {
        "new" => { let chat = b.looking.lock().unwrap().clone(); if let Ok(t) = b.make(if arg.is_empty() { "about:blank" } else { arg }, chat.as_deref(), false) { b.show(t) } }
        "new-for" => { *b.looking.lock().unwrap() = Some(arg.to_owned()).filter(|a| !a.is_empty()); if let Ok(t) = b.make("about:blank", Some(arg).filter(|a| !a.is_empty()), false) { b.show(t) } }
        "show" => if let Some(t) = id { b.show(t) },
        "close" => if let Some(t) = id { b.close(t) },
        "go" => match (web(showing), Url::parse(arg)) {
            (Some(w), Ok(u)) => { let _ = w.navigate(u); }
            (None, Ok(_)) => { let chat = b.looking.lock().unwrap().clone(); if let Ok(t) = b.make(arg, chat.as_deref(), false) { b.show(t) } }
            _ => {}
        },
        "back" => if let Some(w) = web(showing) { let _ = w.eval("history.back()"); },
        "forward" => if let Some(w) = web(showing) { let _ = w.eval("history.forward()"); },
        "reload" => if let Some(w) = web(showing) { let _ = w.reload(); },
        "stop-agent" => if let Some(t) = id { b.commands.stop(t) },
        "show-download" => if let Some((_, path)) = b.download.lock().unwrap().clone() { let _ = std::process::Command::new("explorer.exe").arg(format!("/select,{path}")).spawn(); },
        "look" => { *b.looking.lock().unwrap() = Some(arg.to_owned()).filter(|a| !a.is_empty()); b.look() }
        // a picture of the showing tab, which keeps painting off to the side while a menu lies over its place
        "still" => if let Some(t) = showing {
            let shot = tauri::async_runtime::block_on(b.cdp(t, "Page.captureScreenshot", json!({ "format": "jpeg", "quality": 80 })));
            if let Ok(data) = shot && let Some(d) = data["data"].as_str() && b.at.lock().unwrap().1.is_none() { *b.still.lock().unwrap() = Some(format!("data:image/jpeg;base64,{d}")) }
        },
        _ => {}
    }
    b.changed();
}

impl Browser {
    fn state(&self) -> Value {
        let tabs: Vec<Value> = self.tabs.lock().unwrap().iter().map(|t| {
            let agent = self.commands.user_of(t.id).map(|c| (self.names)(&c).unwrap_or(c));
            let icon = Url::parse(&t.url).ok().filter(|u| u.scheme().starts_with("http")).map(|u| format!("{}/favicon.ico", u.origin().ascii_serialization())).unwrap_or_default();
            json!({ "id": t.id, "title": t.title, "url": t.url, "icon": icon, "loading": t.loading, "agent": agent, "stopped": self.commands.is_stopped(t.id), "chats": self.chats_of(t), "byAgent": t.by_agent })
        }).collect();
        let download = self.download.lock().unwrap().clone().map(|(name, path)| json!({ "name": name, "path": path }));
        let showing = *self.showing.lock().unwrap();
        json!({ "t": "browser", "tabs": tabs, "showing": showing, "shown": showing.is_some() && self.at.lock().unwrap().1.is_some(), "download": download, "still": self.still.lock().unwrap().clone(), "popped": self.popped.lock().unwrap().is_some(), "search": search(), "window": self.holder(), "looking": self.looking.lock().unwrap().clone() })
    }
    /// Tells the windows how the tabs are now. From two threads, the older report could come last and stay on screen, so then it is left out.
    fn changed(&self) {
        let n = self.reports.fetch_add(1, SeqCst) + 1;
        let state = self.state();
        let mut told = self.told.lock().unwrap();
        if n > *told { *told = n; (self.tell)(state) }
    }
    fn tab(&self, id: TabId) -> Option<Tab> {
        let t = self.tabs.lock().unwrap().iter().find(|t| t.id == id).cloned()?;
        // Windows takes a child window away with the shellBay window that held it
        if self.app.get_webview_window(&t.label).is_none() { self.tabs.lock().unwrap().retain(|x| x.id != id); return None }
        Some(t)
    }
    /// shellBay's own windows, the main ones first.
    fn windows(&self) -> Vec<WebviewWindow> {
        let mut all: Vec<(String, WebviewWindow)> = self.app.webview_windows().into_iter().filter(|(l, _)| l.starts_with("main") || (l.starts_with('w') && l[1..].chars().all(|c| c.is_ascii_digit()))).collect();
        all.sort_by(|a, b| (!a.0.starts_with("main"), &a.0).cmp(&(!b.0.starts_with("main"), &b.0)));
        all.into_iter().map(|(_, w)| w).collect()
    }
    /// The window tabs go in: the one that last showed the browser, or any shellBay window.
    fn parent(&self) -> Option<WebviewWindow> {
        let wanted = self.at.lock().unwrap().0.clone();
        wanted.and_then(|l| self.app.get_webview_window(&l)).or_else(|| self.windows().into_iter().next())
    }
    /// The window Windows says holds the tabs, by its label.
    fn holder(&self) -> Option<String> {
        let hwnd = self.tabs.lock().unwrap().first()?.hwnd;
        let parent = unsafe { GetParent(hwnd as HWND) } as isize;
        self.windows().into_iter().find(|w| w.hwnd().is_ok_and(|h| h.0 as isize == parent)).map(|w| w.label().to_owned())
    }
    /// A new tab loading url, out of sight until show. chat is the chat it belongs to, if any. Must not be called on the main thread.
    fn make(self: &Arc<Self>, url: &str, chat: Option<&str>, by_agent: bool) -> Result<TabId, String> {
        let parent = self.parent().ok_or(crate::keeper::BROWSER_CLOSED)?;
        let url = Url::parse(url).map_err(|_| format!("\"{url}\" is not a web address."))?;
        let id = self.next.fetch_add(1, Relaxed);
        let label = format!("{LABEL}{id}");
        let (b1, b2, b3, b4) = (self.clone(), self.clone(), self.clone(), self.clone());
        let w = WebviewWindowBuilder::new(&self.app, &label, WebviewUrl::External(url.clone())).parent_raw(parent.hwnd().map_err(|e| e.to_string())?).decorations(false).visible(false).focused(false)
            .data_directory(self.data.clone()).additional_browser_args(ARGS)
            .on_navigation(|u| !OWN_PAGES.contains(&u.scheme()))
            // a sign-in pop-up stays a real pop-up, so the page that opened it hears back; any other new window is a new tab
            .on_new_window(move |u, features| {
                if features.size().is_some() || features.position().is_some() { return NewWindowResponse::Allow }
                let b = b1.clone();
                std::thread::spawn(move || {
                    // it belongs to the chat of the page it came from
                    let chat = b.tab(id).and_then(|t| t.chat);
                    let from = match &chat { Some(c) => b.fronts.lock().unwrap().get(c).copied(), None => *b.showing.lock().unwrap() };
                    if let Ok(t) = b.make(u.as_str(), chat.as_deref(), false) { if new_tab_shows(id, from) { b.show(t) } b.changed() }
                });
                NewWindowResponse::Deny
            })
            .on_document_title_changed(move |w, title| { b2.edit(w.label(), |t| t.title = title); b2.changed() })
            .on_page_load(move |w, p| { let url = p.url().to_string(); let loading = matches!(p.event(), PageLoadEvent::Started); b3.edit(w.label(), |t| { t.url = url; t.loading = loading }); b3.changed() })
            .on_download(move |_, e| {
                match e {
                    DownloadEvent::Requested { url, destination } => {
                        let name = destination.file_name().map(|n| n.to_string_lossy().into_owned()).or_else(|| url.path_segments().and_then(|mut s| s.next_back()).map(str::to_owned)).filter(|n| !n.is_empty()).unwrap_or_else(|| "download".into());
                        *destination = downloads().join(name);
                    }
                    DownloadEvent::Finished { path: Some(path), success: true, .. } => {
                        *b4.download.lock().unwrap() = Some((path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), path.to_string_lossy().into_owned()));
                        b4.changed();
                    }
                    _ => {}
                }
                true
            })
            .build().map_err(|e| e.to_string())?;
        let hwnd = w.hwnd().map_err(|e| e.to_string())?.0 as isize;
        self.tabs.lock().unwrap().push(Tab { id, chat: chat.map(str::to_owned), by_agent, label, parent: parent.label().to_owned(), hwnd, title: url.to_string(), url: url.to_string(), loading: true });
        self.lay();
        self.changed();
        Ok(id)
    }
    fn edit(&self, label: &str, f: impl FnOnce(&mut Tab)) { if let Some(t) = self.tabs.lock().unwrap().iter_mut().find(|t| t.label == label) { f(t) } }
    /// The chats whose side panel shows a tab: the one it belongs to, and any whose agent uses it.
    fn chats_of(&self, t: &Tab) -> Vec<String> {
        let mut all: Vec<String> = t.chat.iter().cloned().collect();
        for c in self.commands.users(t.id) { if !all.contains(&c) { all.push(c) } }
        all
    }
    /// Puts a tab in front for its chats. The person's view stays theirs: it changes only when they look at one of those chats.
    fn show(&self, id: TabId) {
        let Some(t) = self.tab(id) else { return };
        let chats = self.chats_of(&t);
        { let mut fronts = self.fronts.lock().unwrap(); for c in &chats { fronts.insert(c.clone(), id); } }
        let looking = self.looking.lock().unwrap().clone();
        if in_view(&chats, looking.as_deref()) { *self.showing.lock().unwrap() = Some(id) }
        self.lay();
    }
    /// Shows the tab of the chat the person looks at, or none when that chat has none.
    fn look(&self) {
        loop {
            let looking = self.looking.lock().unwrap().clone();
            let tabs: Vec<Tab> = self.tabs.lock().unwrap().clone();
            let all: Vec<(TabId, Vec<String>)> = tabs.iter().map(|t| (t.id, self.chats_of(t))).collect();
            let wanted = looking.as_deref().map_or([None, None], |c| [self.fronts.lock().unwrap().get(c).copied(), self.commands.tab_for(c)]);
            let to = front(&all, wanted, looking.as_deref());
            *self.showing.lock().unwrap() = to;
            // a tab that closed meanwhile does not stay in front
            if to.is_none_or(|id| self.tabs.lock().unwrap().iter().any(|t| t.id == id)) { break }
        }
        self.lay();
    }
    fn focus(&self, chat: &str) {
        if let Some(t) = self.commands.tab_for(chat) { self.show(t) }
    }
    fn close(&self, id: TabId) {
        let Some(t) = self.tab(id) else { return };
        self.tabs.lock().unwrap().retain(|x| x.id != id);
        if let Some(w) = self.app.get_webview_window(&t.label) { let _ = w.destroy(); }
        self.fronts.lock().unwrap().retain(|_, t| *t != id);
        let showed = *self.showing.lock().unwrap() == Some(id);
        if showed { self.look() } else { self.lay() }
    }
    /// The showing tab over its place; every other tab, and the showing one while the panel is hidden, off to the side where it keeps painting.
    /// The tabs belong to the main thread, and moving one from another thread waits for it; so no lock is held while they move,
    /// and the moves are posted rather than waited on, or the main thread waiting for a lock and this waiting for it would both stop.
    /// Always on the window's own thread, with what holds by then: from two threads, an older place could come last and leave the page out of sight.
    fn lay(&self) { let _ = self.app.run_on_main_thread(|| if let Some(b) = BROWSER.get() { b.lay_now() }); }
    fn lay_now(&self) {
        let (at, showing) = (self.at.lock().unwrap().1, *self.showing.lock().unwrap());
        let size = at.unwrap_or(FIRST);
        let moves: Vec<(isize, bool, Box2)> = self.tabs.lock().unwrap().iter().map(|t| {
            let shown = Some(t.id) == showing && at.is_some();
            (t.hwnd, Some(t.id) == showing, if shown { at.unwrap() } else { Box2 { x: -(size.width + 200), y: 0, width: size.width, height: size.height } })
        }).collect();
        for (hwnd, front, b) in moves {
            unsafe { SetWindowPos(hwnd as HWND, if front { HWND_TOP } else { HWND_BOTTOM }, b.x, b.y, b.width, b.height, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS); }
        }
    }
}

/// The person's Downloads folder.
fn downloads() -> PathBuf {
    if let Some(d) = std::env::var_os("SHELLBAY_DOWNLOADS").filter(|d| !d.is_empty()) { let _ = std::fs::create_dir_all(&d); return d.into() }
    std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("Downloads")).unwrap_or_else(std::env::temp_dir)
}

impl Tabs for Browser {
    fn create<'a>(&'a self, url: &'a str, chat: &'a str) -> Fut<'a, Result<TabId, String>> {
        Box::pin(async move {
            let (b, url, chat) = (BROWSER.get().cloned().ok_or("The browser isn't ready.")?, url.to_owned(), chat.to_owned());
            tokio::task::spawn_blocking(move || { let t = b.make(&url, Some(&chat), true)?; b.show(t); b.changed(); Ok(t) }).await.map_err(|e| e.to_string())?
        })
    }
    fn cdp<'a>(&'a self, tab: TabId, method: &'a str, params: Value) -> Fut<'a, Result<Value, String>> {
        Box::pin(async move {
            const CLOSED: &str = "The tab was closed.";
            let w = self.tab(tab).and_then(|t| self.app.get_webview_window(&t.label)).ok_or(CLOSED)?;
            let (tx, mut rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
            let (method, params) = (method.to_owned(), params.to_string());
            w.with_webview(move |pw| unsafe {
                use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                let Ok(core) = pw.controller().CoreWebView2() else { let _ = tx.send(Err(CLOSED.into())); return };
                let tx = Mutex::new(Some(tx));
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, json| {
                    if let Some(tx) = tx.lock().unwrap().take() { let _ = tx.send(r.map(|_| json).map_err(|e| e.message())); }
                    Ok(())
                }));
                let _ = core.CallDevToolsProtocolMethod(&windows_core::HSTRING::from(method), &windows_core::HSTRING::from(params), &handler);
            }).map_err(|e| e.to_string())?;
            let start = Instant::now();
            loop {
                tokio::select! {
                    r = &mut rx => return r.map_err(|_| CLOSED.to_string())?.and_then(|j| serde_json::from_str(&j).map_err(|e| e.to_string())),
                    _ = tokio::time::sleep(Duration::from_millis(300)) => {
                        if self.tab(tab).is_none() { return Err(CLOSED.into()) }
                        if start.elapsed() > CALL { return Err("The page didn't answer in 30 seconds.".into()) }
                    }
                }
            }
        })
    }
    /// DevTools tells again what a page already logged when it is asked to listen, so nothing listens until an agent asks.
    fn logs<'a>(&'a self, tab: TabId) -> Fut<'a, Result<Vec<(String, Value)>, String>> {
        Box::pin(async move {
            const EVENTS: [&str; 3] = ["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded"];
            let w = self.tab(tab).and_then(|t| self.app.get_webview_window(&t.label)).ok_or("The tab was closed.")?;
            let heard: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
            // by event, its token, to stop listening with
            let tokens: Arc<Mutex<Vec<(&'static str, i64)>>> = Arc::default();
            let (h, t) = (heard.clone(), tokens.clone());
            w.with_webview(move |pw| unsafe {
                use webview2_com::DevToolsProtocolEventReceivedEventHandler;
                let Ok(core) = pw.controller().CoreWebView2() else { return };
                for name in EVENTS {
                    let (h, mut token) = (h.clone(), 0i64);
                    let Ok(r) = core.GetDevToolsProtocolEventReceiver(&windows_core::HSTRING::from(name)) else { continue };
                    let _ = r.add_DevToolsProtocolEventReceived(&DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, a| {
                        let Some(a) = a else { return Ok(()) };
                        let mut json = windows_core::PWSTR::null();
                        a.ParameterObjectAsJson(&mut json)?;
                        let v = serde_json::from_str(&webview2_com::take_pwstr(json)).unwrap_or_default();
                        let mut h = h.lock().unwrap();
                        if h.len() < 2000 { h.push((name.to_owned(), v)) }
                        Ok(())
                    })), &mut token);
                    t.lock().unwrap().push((name, token));
                }
            }).map_err(|e| e.to_string())?;
            let mut went = Ok(());
            for m in ["Runtime.enable", "Log.enable"] { if let Err(e) = self.cdp(tab, m, json!({})).await { went = Err(e) } }
            tokio::time::sleep(Duration::from_millis(300)).await;
            for m in ["Log.disable", "Runtime.disable"] { let _ = self.cdp(tab, m, json!({})).await; }
            let _ = w.with_webview(move |pw| unsafe {
                let Ok(core) = pw.controller().CoreWebView2() else { return };
                for (name, token) in tokens.lock().unwrap().iter() { if let Ok(r) = core.GetDevToolsProtocolEventReceiver(&windows_core::HSTRING::from(*name)) { let _ = r.remove_DevToolsProtocolEventReceived(*token); } }
            });
            went?;
            Ok(std::mem::take(&mut *heard.lock().unwrap()))
        })
    }
    fn list(&self) -> Vec<TabInfo> { self.tabs.lock().unwrap().iter().map(|t| TabInfo { id: t.id, title: t.title.clone(), url: t.url.clone() }).collect() }
    fn info(&self, tab: TabId) -> Option<TabInfo> { self.tab(tab).map(|t| TabInfo { id: t.id, title: t.title, url: t.url }) }
    fn show(&self, tab: TabId) { Browser::show(self, tab); self.changed() }
    fn windowed(&self) -> bool { !self.windows().is_empty() }
}

/// Whether a window placing the browser takes the tabs: when it shows them, or when they are its own or no window's.
/// A window hiding its Browser tab leaves them with another window showing them.
fn takes(this: &str, holder: Option<&str>, at: Option<Box2>) -> bool { at.is_some() || holder.is_none_or(|h| h == this) }
/// Whether a side panel looking at this chat shows a tab of these chats. A tab of no chat shows in all of them, so none is ever lost.
fn in_view(chats: &[String], looking: Option<&str>) -> bool { chats.is_empty() || looking.is_none_or(|l| chats.iter().any(|c| c == l)) }
/// The tab in front for a chat: the first of these it can show, or else its newest.
fn front(tabs: &[(TabId, Vec<String>)], wanted: [Option<TabId>; 2], looking: Option<&str>) -> Option<TabId> {
    let mine = |id: &TabId| tabs.iter().any(|(t, chats)| t == id && in_view(chats, looking));
    wanted.into_iter().flatten().find(mine).or_else(|| tabs.iter().rev().map(|t| t.0).find(mine))
}
/// Whether a tab a link opened comes forward: only when the tab it came from is the one its chat has in front.
fn new_tab_shows(opener: TabId, showing: Option<TabId>) -> bool { showing.is_none_or(|s| s == opener) }

#[cfg(test)]
mod tests {
    use super::*;
    const SOME: Option<Box2> = Some(Box2 { x: 0, y: 0, width: 400, height: 300 });

    #[test]
    fn tabs_keep_smartscreen() { assert!(!ARGS.contains("SmartScreen"), "the browser visits any site, so its phishing and download checks stay on") }

    #[test]
    fn a_window_hiding_its_panel_leaves_the_tabs_where_another_shows_them() {
        assert!(!takes("w2", Some("main"), None), "w2 switched away from Browser while main shows it");
        assert!(takes("w2", Some("main"), SOME), "w2 shows the Browser tab, so the tabs come to it");
        assert!(takes("main", Some("main"), None), "the window holding them hides them");
        assert!(takes("w2", None, None), "nothing holds them yet");
    }

    #[test]
    fn a_chat_shows_its_own_tabs_and_never_anothers() {
        let of = |c: &[&str]| c.iter().map(|c| c.to_string()).collect::<Vec<_>>();
        let tabs = [(1, of(&["a"])), (2, of(&["b"])), (3, of(&["a"])), (4, of(&["c", "b"]))];
        assert_eq!(front(&tabs, [Some(1), Some(3)], Some("a")), Some(1), "the one it had in front");
        assert_eq!(front(&tabs, [Some(9), Some(1)], Some("a")), Some(1), "that one closed, so the one its agent uses");
        assert_eq!(front(&tabs, [Some(2), None], Some("a")), Some(3), "never another chat's; its newest");
        assert_eq!(front(&tabs, [None, None], Some("b")), Some(4), "one its agent took from another chat");
        assert_eq!(front(&tabs, [None, None], Some("d")), None, "a chat with no pages shows none");
        assert_eq!(front(&[(5, vec![])], [None, None], Some("d")), Some(5), "a page of no chat isn't lost");
    }

    #[test]
    fn a_link_opening_a_new_tab_comes_forward_only_from_the_showing_tab() {
        assert!(new_tab_shows(3, Some(3)));
        assert!(!new_tab_shows(3, Some(1)), "a background chat's link doesn't take the view away");
        assert!(new_tab_shows(3, None));
    }
}
