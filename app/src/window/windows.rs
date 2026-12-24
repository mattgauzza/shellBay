//! The main window, and the sessions and projects that have their own.
//! Window calls wait for the main thread, which can itself be waiting for a lock here. So no lock is held during one.
use super::Shell;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::{HashMap, hash_map::Entry}, fs, mem::zeroed, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed}}, time::Duration};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, ipc::{Channel, InvokeResponseBody}, webview::NewWindowResponse};
use tokio::{sync::Notify, time::timeout};
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

pub type Page = Channel<InvokeResponseBody>;
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub struct Box2 { pub x: i32, pub y: i32, pub width: i32, pub height: i32 }
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Saved { #[serde(flatten)] at: Box2, #[serde(default)] max: bool }

/// Events for one page, sent in groups. The next group waits until the page has taken the last, so a busy page is never buried.
#[derive(Default)]
struct Out { queue: Mutex<Vec<String>>, size: AtomicUsize, page: Mutex<Option<Page>>, wake: Notify, took: Notify, closed: AtomicBool }
impl Out {
    fn push(&self, text: String) { self.size.fetch_add(text.len(), Relaxed); self.queue.lock().unwrap().push(text); self.wake.notify_one() }
    async fn carry(self: Arc<Self>) {
        while !self.closed.load(Relaxed) {
            let page = self.page.lock().unwrap().clone();
            let group = if page.is_some() { std::mem::take(&mut *self.queue.lock().unwrap()) } else { vec![] };
            let Some(page) = page.filter(|_| !group.is_empty()) else { self.wake.notified().await; continue };
            let _ = page.send(InvokeResponseBody::Json(format!("[{}]", group.join(","))));
            let _ = timeout(Duration::from_secs(2), self.took.notified()).await;
            self.size.fetch_sub(group.iter().map(String::len).sum(), Relaxed);
        }
    }
}

#[derive(Clone)]
struct Place { label: String, /** "session=<ID>" or "project=<folder>". None for the main window. */ own: Option<String>, hwnd: isize, /** It filled the screen when it was last closed. */ max: bool, out: Arc<Out> }
#[derive(Default)]
struct Inner { open: Vec<Place>, /** Which window shows each session, so output goes only there. */ owner: HashMap<String, String>, saved: HashMap<String, Saved>, made: usize, /** Windows being made, and whether one was closed meanwhile. */ making: HashMap<String, bool> }
pub struct Windows { app: AppHandle, file: PathBuf, data: PathBuf, pub quiet: bool, inner: Mutex<Inner> }

pub fn project_key(root: &str) -> String { root.to_lowercase() }

/// For the tests: the window works as always, but cannot be seen, clicked or found in the taskbar.
fn unseen(w: HWND) {
    unsafe {
        SetWindowLongPtrW(w, GWL_EXSTYLE, GetWindowLongPtrW(w, GWL_EXSTYLE) & !(WS_EX_APPWINDOW as isize) | (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) as isize);
        SetLayeredWindowAttributes(w, 0, 0, LWA_ALPHA);
    }
}

impl Windows {
    pub fn new(app: AppHandle, home: &Path) -> Self {
        let file = home.join("windows.json");
        // the first time, or damaged: start in the middle
        let saved = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Self { app, file, data: home.join("app"), quiet: std::env::var_os("SHELLBAY_QUIET").is_some(), inner: Mutex::new(Inner { saved, ..Inner::default() }) }
    }
    fn places(&self) -> Vec<Place> { self.inner.lock().unwrap().open.clone() }
    fn place(&self, test: impl Fn(&Place) -> bool) -> Option<Place> { self.inner.lock().unwrap().open.iter().find(|p| test(p)).cloned() }

    /// Opens a window, or brings it forward. Returns its label. Must not be called on the main thread.
    pub fn open(&self, own: Option<String>, at: Option<(i32, i32)>) -> Option<String> {
        let name = own.clone().unwrap_or_else(|| "main".into());
        loop {
            if let Some(p) = self.place(|p| p.own == own) { self.front(&p.label); return Some(p.label) }
            // asked for twice at once: the second waits for the first
            if let Entry::Vacant(e) = self.inner.lock().unwrap().making.entry(name.clone()) { e.insert(false); break }
            std::thread::sleep(Duration::from_millis(20));
        }
        // the browser part of a copy that just ended can still be closing, and no window can be made until it is gone
        let label = (0..40).find_map(|n| { if n > 0 { std::thread::sleep(Duration::from_millis(500)) } self.make(own.clone(), at) });
        let unwanted = self.inner.lock().unwrap().making.remove(&name) == Some(true);
        if let (true, Some(own)) = (unwanted, own) { self.close(&own) }
        label
    }
    fn make(&self, own: Option<String>, at: Option<(i32, i32)>) -> Option<String> {
        let n = { let mut i = self.inner.lock().unwrap(); i.made += 1; i.made };
        let name = own.clone().unwrap_or_else(|| "main".into());
        let (label, page) = (if own.is_some() { format!("w{n}") } else { format!("main{n}") }, own.as_ref().map_or_else(|| "index.html".into(), |o| format!("index.html#{}", o.replace('\\', "/"))));
        let win = WebviewWindowBuilder::new(&self.app, &label, WebviewUrl::App(page.into())).title("shellBay").decorations(false).visible(false).focused(false).min_inner_size(480., 320.)
            .background_color(tauri::window::Color(0x22, 0x33, 0x3f, 0xff)).data_directory(self.data.clone()).disable_drag_drop_handler()
            .on_navigation(|u| u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost")).on_new_window(|_, _| NewWindowResponse::Deny).build().inspect_err(|e| eprintln!("no window yet: {e}")).ok()?;
        harden(&win);
        let hwnd = win.hwnd().ok()?.0 as HWND;
        if self.quiet { unseen(hwnd) }
        let saved = self.inner.lock().unwrap().saved.get(&name).copied();
        let scale = win.scale_factor().unwrap_or(1.);
        let px = |n: f64| (n * scale) as i32;
        let (w, h) = if own.is_some() { (px(900.), px(620.)) } else { (px(1280.), px(820.)) };
        let want = match (at, saved) { (Some((x, y)), s) => Some(Box2 { x: x - px(200.), y: y - px(20.), width: s.map_or(w, |s| s.at.width), height: s.map_or(h, |s| s.at.height) }), (None, s) => s.map(|s| s.at) };
        put(hwnd, visible_bounds(want, (w, h), (px(480.), px(320.)), &self.screens()));
        let out: Arc<Out> = Arc::default();
        tauri::async_runtime::spawn(out.clone().carry());
        self.inner.lock().unwrap().open.push(Place { label: label.clone(), own: own.clone(), hwnd: hwnd as isize, max: at.is_none() && saved.is_some_and(|s| s.max), out });
        let (app, l, handle) = (self.app.clone(), label.clone(), hwnd as isize);
        win.on_window_event(move |e| {
            let shell = app.state::<Arc<Shell>>().inner().clone();
            match e {
                WindowEvent::CloseRequested { .. } => { super::browser::owner_closing(handle); shell.windows.keep_place(&name, handle) }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if let WindowEvent::Moved(_) = e { shell.windows.moved(&shell, &l) }
                    if let Some(w) = app.get_webview_window(&l) && let Ok(at) = w.inner_position() { super::browser::follow(handle, (at.x, at.y), w.scale_factor().unwrap_or(1.)) }
                }
                WindowEvent::Destroyed => { let l = l.clone(); std::thread::spawn(move || shell.windows.gone(&shell, &l)); }
                _ => {}
            }
        });
        if own.is_some() { self.say_apart() }
        // the page shows the window when it is ready; this is for a page that never is
        let (app, l) = (self.app.clone(), label.clone());
        std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(4)); app.state::<Arc<Shell>>().windows.show(&l) });
        Some(label)
    }
    /// Shows a window for the first time.
    fn show(&self, label: &str) {
        let Some(p) = self.place(|p| p.label == label) else { return };
        if unsafe { IsWindowVisible(p.hwnd as HWND) } != 0 { return }
        if self.quiet { unsafe { ShowWindow(p.hwnd as HWND, SW_SHOWNOACTIVATE); } return }
        let Some(w) = self.app.get_webview_window(label) else { return };
        if p.max { let _ = w.maximize(); }
        let _ = w.show();
        let _ = w.set_focus();
    }
    pub fn front(&self, label: &str) {
        let Some(w) = self.app.get_webview_window(label).filter(|_| !self.quiet) else { return };
        if w.is_minimized().unwrap_or(false) { let _ = w.unminimize(); }
        let _ = w.show();
        let _ = w.set_focus();
    }
    fn screens(&self) -> Vec<Box2> {
        let all = self.app.available_monitors().unwrap_or_default();
        let first = self.app.primary_monitor().ok().flatten().map(|m| *m.position());
        let mut out: Vec<_> = all.iter().map(|m| { let a = m.work_area(); (Some(*m.position()) != first, Box2 { x: a.position.x, y: a.position.y, width: a.size.width as i32, height: a.size.height as i32 }) }).collect();
        out.sort_by_key(|s| s.0);
        out.into_iter().map(|s| s.1).collect()
    }
    fn keep_place(&self, name: &str, hwnd: isize) {
        let p = placement(hwnd as HWND);
        let (r, max) = (p.rcNormalPosition, p.showCmd == SW_SHOWMAXIMIZED as u32);
        let mut i = self.inner.lock().unwrap();
        if i.saved.len() > 60 { i.saved.retain(|n, _| n == "main") }
        i.saved.insert(name.into(), Saved { at: Box2 { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }, max });
        let _ = fs::write(&self.file, serde_json::to_string(&i.saved).unwrap_or_default()); // only the position can be lost
    }
    fn gone(&self, shell: &Shell, label: &str) {
        let (own, sessions) = {
            let mut i = self.inner.lock().unwrap();
            let Some(at) = i.open.iter().position(|p| p.label == label) else { return };
            let p = i.open.remove(at);
            p.out.closed.store(true, Relaxed);
            p.out.wake.notify_one();
            (p.own, i.owner.extract_if(|_, l| l == label).map(|(s, _)| s).collect::<Vec<_>>())
        };
        for id in sessions { shell.keeper.send(&json!({ "t": "detach", "id": id })) }
        let shown = shell.showing(label, None);
        shell.keeper.send(&json!({ "t": "showing", "ids": shown["ids"] }));
        if own.is_some() { self.say_apart() }
    }
    pub fn close(&self, own: &str) {
        if let Some(unwanted) = self.inner.lock().unwrap().making.get_mut(own) { *unwanted = true; return }
        if let Some(w) = self.place(|p| p.own.as_deref() == Some(own)).and_then(|p| self.app.get_webview_window(&p.label)) { let _ = w.close(); }
    }

    /// A person moves one of the separate windows. The drag watcher follows it until the mouse is let go.
    fn moved(&self, shell: &Shell, label: &str) {
        let Some(own) = self.place(|p| p.label == label).and_then(|p| p.own) else { return };
        if super::drag::mouse().down { *shell.moving.lock().unwrap() = Some(own) }
    }

    /// The page is there and takes events from now on.
    pub fn ready(&self, label: &str, page: Page, first: Vec<Value>) {
        let Some(p) = self.place(|p| p.label == label) else { return };
        {
            let mut q = p.out.queue.lock().unwrap();
            // what an earlier page missed is in the list it gets now, except a session it was asked to show
            let asked: Vec<String> = q.drain(..).filter(|m| m.contains("\"t\":\"show\"")).collect();
            q.extend(first.iter().map(Value::to_string).chain(asked));
            p.out.size.store(q.iter().map(String::len).sum(), Relaxed);
        }
        *p.out.page.lock().unwrap() = Some(page);
        p.out.wake.notify_one();
        self.show(label);
    }
    pub fn took(&self, label: &str) { if let Some(p) = self.place(|p| p.label == label) { p.out.took.notify_one() } }
    /// The most that any page has not taken yet.
    pub fn behind(&self) -> usize { self.places().iter().map(|p| p.out.size.load(Relaxed)).max().unwrap_or(0) }

    pub fn all(&self, m: &Value) { let text = m.to_string(); for p in self.places() { p.out.push(text.clone()) } }
    pub fn tell(&self, label: &str, m: &Value) { if let Some(p) = self.place(|p| p.label == label) { p.out.push(m.to_string()) } }
    pub fn to_owner(&self, m: &Value) {
        let i = self.inner.lock().unwrap();
        if let Some(p) = m["id"].as_str().and_then(|id| i.owner.get(id)).and_then(|l| i.open.iter().find(|p| p.label == *l)) { p.out.push(m.to_string()) }
    }
    pub fn own(&self, id: &str, label: &str) { self.inner.lock().unwrap().owner.insert(id.into(), label.into()); }
    /// Only the window that shows a session can let go of it; an older one closing late must not.
    pub fn disown(&self, id: &str, label: &str) -> bool {
        let mut i = self.inner.lock().unwrap();
        i.owner.get(id).is_some_and(|l| l == label) && i.owner.remove(id).is_some()
    }
    pub fn looking_at(&self, id: &str) -> bool {
        let label = self.inner.lock().unwrap().owner.get(id).cloned();
        label.and_then(|l| self.app.get_webview_window(&l)).is_some_and(|w| w.is_focused().unwrap_or(false))
    }

    /// What a window is for: the session or the project it holds.
    pub fn holds(&self, label: &str, kind: &str) -> Option<String> { self.place(|p| p.label == label)?.own?.strip_prefix(kind).map(str::to_owned) }
    pub fn has(&self, own: &str) -> Option<String> { self.place(|p| p.own.as_deref() == Some(own)).map(|p| p.label) }
    pub fn apart(&self) -> (Vec<String>, Vec<String>) {
        let of = |kind: &str| self.places().iter().filter_map(|p| p.own.as_deref()?.strip_prefix(kind).map(str::to_owned)).collect();
        (of("session="), of("project="))
    }
    fn say_apart(&self) { let (popped, projects) = self.apart(); self.all(&json!({ "t": "popped", "popped": popped, "projects": projects })) }
    /// Windows with a list that can be seen, as label and handle. The main one is first.
    pub fn lists(&self) -> Vec<(String, isize)> {
        self.places().into_iter().filter(|p| p.own.as_ref().is_none_or(|o| o.starts_with("project=")) && unsafe { IsWindowVisible(p.hwnd as HWND) != 0 && IsIconic(p.hwnd as HWND) == 0 }).map(|p| (p.label, p.hwnd)).collect()
    }
}

fn placement(hwnd: HWND) -> WINDOWPLACEMENT { unsafe { let mut p: WINDOWPLACEMENT = zeroed(); p.length = size_of::<WINDOWPLACEMENT>() as u32; GetWindowPlacement(hwnd, &mut p); p } }
fn put(hwnd: HWND, b: Box2) {
    // twice: moving to a screen with another sharpness changes the size
    for _ in 0..2 { unsafe { SetWindowPos(hwnd, std::ptr::null_mut(), b.x, b.y, b.width, b.height, SWP_NOZORDER | SWP_NOACTIVATE); } }
}

/// Saved bounds, moved onto a screen that exists. The first screen is the main one.
fn visible_bounds(saved: Option<Box2>, usual: (i32, i32), least: (i32, i32), screens: &[Box2]) -> Box2 {
    let b = saved.unwrap_or(Box2 { x: i32::MIN / 4, y: 0, width: usual.0, height: usual.1 });
    // enough of the title bar must be reachable to drag it
    let on = |s: &&Box2| b.x + b.width > s.x + 120 && b.x < s.x + s.width - 120 && b.y >= s.y - 10 && b.y < s.y + s.height - 60;
    let there = screens.iter().find(on);
    let Some(s) = there.or(screens.first()) else { return Box2 { x: 60, y: 60, ..b } };
    let (w, h) = (b.width.max(least.0).min(s.width), b.height.max(least.1).min(s.height));
    if there.is_some() { Box2 { x: b.x, y: b.y, width: w, height: h } } else { Box2 { x: s.x + (s.width - w) / 2, y: s.y + (s.height - h) / 2, width: w, height: h } }
}

/// What the browser's menu offers that has no place in shellBay.
const BROWSER_ITEMS: &[&str] = &["back", "forward", "reload", "saveAs", "print", "createQrCode", "inspectElement", "share", "webCapture", "writingDirection", "openLinkInNewWindow", "saveImageAs", "copyImage", "copyImageLocation", "copyLinkToClipboard"];
/// Turns off what makes a page behave like a browser: its menu and shortcuts, and asking for the camera and the like.
fn harden(win: &WebviewWindow) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ContextMenuRequestedEventHandler, ExecuteScriptCompletedHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler, WebMessageReceivedEventHandler};
    use windows_core::Interface;
    let _ = win.with_webview(|w| unsafe {
        let Ok(core) = w.controller().CoreWebView2() else { return };
        if let Ok(s) = core.Settings() {
            let _ = s.SetIsStatusBarEnabled(false);
            let _ = s.SetIsZoomControlEnabled(false);
            if let Ok(s) = s.cast::<ICoreWebView2Settings3>() { let _ = s.SetAreBrowserAcceleratorKeysEnabled(false); }
        }
        let mut token = 0;
        // the browser's own menu only where text is typed, for its spelling suggestions, and without what makes it a browser.
        // Everywhere else shellBay draws its own menus
        if let Ok(c) = core.cast::<ICoreWebView2_11>() {
            let _ = c.add_ContextMenuRequested(&ContextMenuRequestedEventHandler::create(Box::new(|_, a| {
                let Some(a) = a else { return Ok(()) };
                let mut editable = windows_core::BOOL(0);
                if a.ContextMenuTarget().and_then(|t| t.IsEditable(&mut editable)).is_err() || !editable.as_bool() { return a.SetHandled(true) }
                if let Ok(items) = a.MenuItems() {
                    let mut n = 0;
                    let _ = items.Count(&mut n);
                    for i in (0..n).rev() {
                        let Ok(item) = items.GetValueAtIndex(i) else { continue };
                        let mut name = windows_core::PWSTR::null();
                        if item.Name(&mut name).is_err() { continue }
                        if BROWSER_ITEMS.contains(&webview2_com::take_pwstr(name).as_str()) { let _ = items.RemoveValueAtIndex(i); }
                    }
                }
                Ok(())
            })), &mut token);
        }
        let _ = core.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)))), &mut token);
        // a page that stops working comes back by itself; the sessions are not affected
        // a page is not told where a dropped file is. It hands the files over, and is told where they are
        let _ = core.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(|w, a| {
            let (Some(w), Some(a)) = (w, a) else { return Ok(()) };
            let mut said = windows_core::PWSTR::null();
            if a.TryGetWebMessageAsString(&mut said).is_err() { return Ok(()) }
            let said = webview2_com::take_pwstr(said);
            let Some(id) = said.strip_prefix(WHERE) else { return Ok(()) };
            let paths = dropped_paths(&a);
            let js = format!("dispatchEvent(new CustomEvent('shellbay-where',{{detail:{}}}))", serde_json::json!({ "id": id, "paths": paths }));
            let _ = w.ExecuteScript(&windows_core::HSTRING::from(js), &ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(()))));
            Ok(())
        })), &mut token);
        let _ = core.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(|w, _| w.map_or(Ok(()), |w| { let _ = w.Reload(); Ok(()) }))), &mut token);
    });
}

/// What the page says before it hands over files whose places it wants.
const WHERE: &str = "shellbay-where:";

/// Where each file handed over with a message is.
unsafe fn dropped_paths(a: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebMessageReceivedEventArgs) -> Vec<String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows_core::Interface;
    let Some(all) = a.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().ok().and_then(|a| unsafe { a.AdditionalObjects() }.ok()) else { return vec![] };
    let mut n = 0;
    if unsafe { all.Count(&mut n) }.is_err() { return vec![] }
    (0..n).filter_map(|i| {
        let f = unsafe { all.GetValueAtIndex(i) }.ok()?.cast::<ICoreWebView2File>().ok()?;
        let mut p = windows_core::PWSTR::null();
        unsafe { f.Path(&mut p) }.ok()?;
        Some(webview2_com::take_pwstr(p)).filter(|p| !p.is_empty())
    }).collect()
}

#[test]
fn windows_open_where_they_can_be_seen() {
    let (a, b) = (Box2 { x: 0, y: 0, width: 1920, height: 1040 }, Box2 { x: 1920, y: 0, width: 1280, height: 1000 });
    let at = |x, y, width, height| visible_bounds(Some(Box2 { x, y, width, height }), (1280, 820), (480, 320), &[a, b]);
    assert_eq!(visible_bounds(None, (1280, 820), (480, 320), &[a, b]), Box2 { x: 320, y: 110, width: 1280, height: 820 });
    assert_eq!(at(2000, 50, 900, 600), Box2 { x: 2000, y: 50, width: 900, height: 600 });
    assert_eq!(at(5000, 50, 900, 600), Box2 { x: 510, y: 220, width: 900, height: 600 });
    assert_eq!(at(10, 10, 9000, 10), Box2 { x: 10, y: 10, width: 1920, height: 320 });
}
