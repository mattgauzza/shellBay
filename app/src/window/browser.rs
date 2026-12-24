//! Keeps Matt's own Chrome window stuck over the side panel: owned by shellBay's window, so it stays above it and minimises with it, and placed over the panel.
//! Chrome is never put inside shellBay's window, which breaks its keyboard and scaling.
use crate::base::chrome;
use serde_json::{Value, json};
use std::{sync::Mutex, time::{Duration, Instant}};
use windows_sys::Win32::{Foundation::{HWND, LPARAM, RECT}, UI::WindowsAndMessaging::*};

/// The panel's Chrome window and where it was before shellBay took it.
#[derive(Default)]
struct Glue { chrome: isize, owner: isize, before: Option<[i32; 4]>, placed: Option<[i32; 4]>, css: Option<[f64; 4]>, shown: bool, state: &'static str, profile: String, last_active: isize, known: Vec<isize>, token: String, at: Option<((i32, i32), f64)>, retie: bool, zoomed: bool, least: i32 }
static G: Mutex<Glue> = Mutex::new(Glue { chrome: 0, owner: 0, before: None, placed: None, css: None, shown: false, state: "none", profile: String::new(), last_active: 0, known: Vec::new(), token: String::new(), at: None, retie: false, zoomed: false, least: 0 });

/// What the Browser tab shows: none, opening, in-panel, popped, closed or no-extension.
/// The token of the panel's window while Chrome is the panel's, so a keeper that started again can be told it.
pub fn token() -> Option<String> { let g = G.lock().unwrap(); (matches!(g.state, "in-panel" | "popped") && !g.token.is_empty()).then(|| g.token.clone()) }

/// least is the width Chrome won't go narrower than, in the page's pixels, once it is known, so the panel can be made that wide.
pub fn state() -> Value { let g = G.lock().unwrap(); let least = g.at.map_or(0, |(_, s)| (g.least as f64 / s).ceil() as i32); json!({ "t": "browser", "state": g.state, "profile": g.profile, "least": least }) }

fn rect(h: isize) -> Option<[i32; 4]> {
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    (unsafe { GetWindowRect(h as HWND, &mut r) } != 0).then_some([r.left, r.top, r.right - r.left, r.bottom - r.top])
}
/// What the glue did, for finding out why Chrome left the panel. Kept short in shellBay's home.
fn note(what: &str) {
    let f = crate::base::home::home().join("browser-glue.log");
    if std::fs::metadata(&f).is_ok_and(|m| m.len() > 200_000) { let _ = std::fs::remove_file(&f); }
    if let Ok(mut o) = std::fs::OpenOptions::new().create(true).append(true).open(f) { use std::io::Write; let _ = writeln!(o, "{} {what}", crate::base::now()); }
}
fn pid_of(h: isize) -> u32 { let mut p = 0; unsafe { GetWindowThreadProcessId(h as HWND, &mut p) }; p }
fn alive(h: isize) -> bool { h != 0 && unsafe { IsWindow(h as HWND) } != 0 }
/// Which Chrome profile a window is of, by the taskbar identity Chrome gives each profile's windows. Empty when it can't be read.
fn profile_of(h: isize) -> String {
    use windows::Win32::{Foundation::{HWND as W, PROPERTYKEY}, UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow}};
    const APP_ID: PROPERTYKEY = PROPERTYKEY { fmtid: windows_core::GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3), pid: 5 };
    unsafe { SHGetPropertyStoreForWindow::<IPropertyStore>(W(h as _)).and_then(|s| s.GetValue(&APP_ID)).map(|v| v.to_string()).unwrap_or_default() }
}
fn own(chrome: isize, owner: isize) { unsafe { SetWindowLongPtrW(chrome as HWND, GWLP_HWNDPARENT, owner) }; }

/// The visible top-level window whose title holds the token, as Chrome titles shellBay's start page.
fn find(token: &str) -> Option<isize> {
    unsafe extern "system" fn each(h: HWND, found: LPARAM) -> i32 {
        let (want, out) = unsafe { &mut *(found as *mut (String, isize)) };
        let mut b = [0u16; 512];
        let n = unsafe { GetWindowTextW(h, b.as_mut_ptr(), 512) };
        if n > 0 && unsafe { IsWindowVisible(h) } != 0 && String::from_utf16_lossy(&b[..n as usize]).contains(want.as_str()) { *out = h as isize; return 0 }
        1
    }
    let mut look = (token.to_owned(), 0isize);
    unsafe { EnumWindows(Some(each), &mut look as *mut _ as LPARAM) };
    (look.1 != 0).then_some(look.1)
}

/// Opens a Chrome window in the profile with shellBay's start page, and takes it into the panel. tell lets every window know.
pub fn open(profile: &str, token: &str, owner: isize, tell: &dyn Fn(Value)) -> Result<(), String> {
    let exe = chrome::chrome_exe().ok_or("Chrome isn't installed on this PC.")?;
    release();
    { let mut g = G.lock().unwrap(); g.state = "opening"; g.profile = profile.to_owned(); g.token = token.to_owned(); }
    tell(state());
    let page = format!("chrome-extension://{}/start.html#{token}", chrome::EXTENSION_ID);
    { use std::os::windows::process::CommandExt; std::process::Command::new(&exe).arg(format!("--profile-directory={profile}")).arg("--new-window").arg(&page).creation_flags(0x0800_0000).spawn() }.map_err(|e| format!("Chrome didn't start: {e}"))?;
    let end = Instant::now() + Duration::from_secs(15);
    let found = loop {
        if let Some(h) = find(token) { break h }
        if Instant::now() > end { let mut g = G.lock().unwrap(); g.state = "closed"; drop(g); tell(state()); return Err("Chrome's window didn't show up.".into()) }
        std::thread::sleep(Duration::from_millis(100));
    };
    take(found, owner);
    tell(state());
    Ok(())
}

/// The top-level windows a program has open now.
fn windows_of(pid: u32) -> Vec<isize> {
    unsafe extern "system" fn each(h: HWND, found: LPARAM) -> i32 {
        let (pid, out) = unsafe { &mut *(found as *mut (u32, Vec<isize>)) };
        if pid_of(h as isize) == *pid { out.push(h as isize) }
        1
    }
    let mut look = (pid, vec![]);
    unsafe { EnumWindows(Some(each), &mut look as *mut _ as LPARAM) };
    look.1
}

/// Takes a Chrome window into the panel, remembering where it was, and which of Chrome's windows were open already.
fn take(chrome: isize, owner: isize) {
    let known = windows_of(pid_of(chrome));
    // a maximised window can't sit in the panel: it goes back to its usual size, and is maximised again when it is given back
    // a minimised one, as Chrome sometimes opens a window behind others, comes back to its usual size too
    let zoomed = unsafe { IsZoomed(chrome as HWND) } != 0;
    note(&format!("take {chrome} rect {:?} zoomed {zoomed} minimised {}", rect(chrome), unsafe { IsIconic(chrome as HWND) } != 0));
    if zoomed || unsafe { IsIconic(chrome as HWND) } != 0 { unsafe { ShowWindow(chrome as HWND, SW_RESTORE) }; }
    let mut g = G.lock().unwrap();
    (g.known, g.zoomed) = (known, zoomed);
    g.before = rect(chrome);
    (g.chrome, g.owner, g.state, g.placed, g.last_active, g.shown) = (chrome, owner, "in-panel", None, chrome, false);
    own(chrome, owner);
    // out of sight until the Browser tab says where the panel is
    unsafe { ShowWindow(chrome as HWND, SW_HIDE) };
}

/// Where the panel is, in CSS pixels inside shellBay's window, whose inside starts at origin (physical pixels) and is scaled by scale. show false hides Chrome.
/// Gives true when Chrome turned out wider than the panel, so the page should make the panel wider.
pub fn place(owner: isize, origin: (i32, i32), scale: f64, css: [f64; 4], show: bool) -> bool {
    let mut g = G.lock().unwrap();
    if g.owner != owner { return false }
    (g.css, g.shown) = (Some(css), show);
    let was = g.least;
    put(&mut g, origin, scale);
    g.least > was
}

/// shellBay's window moved or changed size: Chrome goes with it.
pub fn follow(owner: isize, origin: (i32, i32), scale: f64) {
    let mut g = G.lock().unwrap();
    if g.owner == owner && g.state == "in-panel" { put(&mut g, origin, scale) }
}

fn put(g: &mut Glue, origin: (i32, i32), scale: f64) {
    g.at = Some((origin, scale));
    if g.state != "in-panel" || !alive(g.chrome) { return }
    let Some([x, y, w, h]) = g.css else { return };
    let mut at = [origin.0 + (x * scale).round() as i32, origin.1 + (y * scale).round() as i32, (w * scale).round() as i32, (h * scale).round() as i32];
    // wider than the panel can be made, as in a small window: it keeps to the panel's right edge, over some of the chat, not past shellBay's window
    if g.least > at[2] { at[0] -= g.least - at[2]; at[2] = g.least }
    let h = g.chrome as HWND;
    unsafe {
        // minimised, as when Matt used Chrome's own button: back to its size first, or it can't be placed
        if g.shown && IsIconic(h) != 0 { ShowWindow(h, SW_SHOWNOACTIVATE); }
        if g.shown { SetWindowPos(h, std::ptr::null_mut(), at[0], at[1], at[2], at[3], SWP_NOACTIVATE | SWP_NOOWNERZORDER); }
        // shown and hidden as a window expects to be, so it knows it can be seen
        let seen = IsWindowVisible(h) != 0;
        if g.shown && !seen { ShowWindow(h, SW_SHOWNOACTIVATE); } else if !g.shown && seen { ShowWindow(h, SW_HIDE); }
    }
    g.placed = g.shown.then_some(at);
    // Chrome keeps to its least width, which depends on its toolbar: the panel is made that wide
    if g.shown && let Some(now) = rect(g.chrome) && now[2] > at[2] + 4 && now[2] > g.least { g.least = now[2] }
}

/// Gives Chrome's window back as it was: no owner, its old place and size, shown.
pub fn release() {
    let mut g = G.lock().unwrap();
    if alive(g.chrome) {
        own(g.chrome, 0);
        if let Some([x, y, w, h]) = g.before { unsafe { SetWindowPos(g.chrome as HWND, std::ptr::null_mut(), x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW) }; }
        if g.zoomed { unsafe { ShowWindow(g.chrome as HWND, SW_SHOWMAXIMIZED) }; }
    }
    *g = Glue { state: "none", profile: std::mem::take(&mut g.profile), ..Glue::default() };
}

/// The window holding Chrome is closing: Chrome goes back first.
pub fn owner_closing(owner: isize) { if G.lock().unwrap().owner == owner { release() } }

/// Chrome's window opened, but shellBay's extension never reported it: it is not on in that profile.
pub fn no_extension() { let mut g = G.lock().unwrap(); if g.state == "in-panel" { g.state = "no-extension" } }

/// Lets Chrome's window go free at its own size, until Back in the panel.
pub fn pop_out() {
    let mut g = G.lock().unwrap();
    if !alive(g.chrome) { return }
    own(g.chrome, 0);
    if let Some([x, y, w, h]) = g.before { unsafe { SetWindowPos(g.chrome as HWND, std::ptr::null_mut(), x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW) }; }
    (g.state, g.placed) = ("popped", None);
}

/// Sticks a popped-out Chrome window back over the panel. The page sends where the panel is when it hears the state.
pub fn back() {
    let mut g = G.lock().unwrap();
    if !alive(g.chrome) || g.state != "popped" { return }
    unsafe { if IsZoomed(g.chrome as HWND) != 0 { ShowWindow(g.chrome as HWND, SW_RESTORE); } }
    g.before = rect(g.chrome);
    own(g.chrome, g.owner);
    g.state = "in-panel";
}

/// Whether an active window of Chrome takes over the panel: it does when it is new, of another profile, and the panel's window was the last of Chrome's windows Matt used, as when he switches profile from its menu.
/// A new window of the same profile, such as Ctrl+N, a tab dragged out or a sign-in popup, leaves the panel alone.
pub fn takes_over(front: isize, panel: isize, last_active: isize, same_program: bool, new: bool, other_profile: bool) -> bool { same_program && new && other_profile && front != panel && last_active == panel }

/// The panel's window changed profile: the keeper must be told which window it is now. Gives true once.
pub fn retie() -> Option<String> { let mut g = G.lock().unwrap(); if !std::mem::take(&mut g.retie) { return None } Some(g.profile.clone()) }
/// The profile and token of the window the panel took over, once its start page has been opened in it.
pub fn retied(profile: &str, token: &str) { let mut g = G.lock().unwrap(); g.profile = profile.to_owned(); g.token = token.to_owned(); }

/// The twice-a-second look while Chrome shows in the panel: Matt moving it, maximising it, closing it, or switching profile from it. Gives true when the state changed.
pub fn look() -> bool {
    let mut g = G.lock().unwrap();
    if g.state != "in-panel" || !g.shown { return false }
    if !alive(g.chrome) { (g.state, g.chrome) = ("closed", 0); return true }
    // minimised with Chrome's own button: it goes back into the panel rather than counting as moved
    if unsafe { IsIconic(g.chrome as HWND) } != 0 { if let Some((origin, scale)) = g.at { put(&mut g, origin, scale) } return false }
    // only its place counts: Chrome keeps to its least size when the panel is narrower than that
    let moved = match (rect(g.chrome), g.placed) { (Some(now), Some(was)) => (now[0] - was[0]).abs() > 4 || (now[1] - was[1]).abs() > 4, _ => false };
    if moved || unsafe { IsZoomed(g.chrome as HWND) } != 0 { note(&format!("pop out: moved {moved} now {:?} placed {:?} zoomed {}", rect(g.chrome), g.placed, unsafe { IsZoomed(g.chrome as HWND) } != 0)); drop(g); pop_out(); return true }
    let front = unsafe { GetForegroundWindow() } as isize;
    // the panel's own window is owned by shellBay's, so it is told apart from Chrome's other windows by itself
    if front == g.chrome { g.last_active = front; return false }
    if front != 0 && pid_of(front) == pid_of(g.chrome) && unsafe { GetWindow(front as HWND, GW_OWNER) }.is_null() {
        let new = !g.known.contains(&front);
        if new { g.known.push(front) }
        if takes_over(front, g.chrome, g.last_active, true, new, profile_of(front) != profile_of(g.chrome)) {
            let (old, owner, css, at) = (g.chrome, g.owner, g.css, g.at);
            own(old, 0);
            if let Some([x, y, w, h]) = g.before { unsafe { SetWindowPos(old as HWND, std::ptr::null_mut(), x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER) }; }
            drop(g);
            take(front, owner);
            // straight into the panel's place, which the page doesn't send again for the same state
            let mut g = G.lock().unwrap();
            (g.css, g.shown, g.retie) = (css, true, true);
            if let Some((origin, scale)) = at { put(&mut g, origin, scale) }
            return true
        }
        g.last_active = front;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_window_of_the_profile_takes_the_panel() {
        assert!(takes_over(2, 1, 1, true, true, true), "a new window of another profile, and the panel's window was used last: switching profile from it");
        assert!(!takes_over(2, 1, 1, true, true, false), "a new window of the same profile: Ctrl+N, a tab dragged out or a sign-in popup");
        assert!(!takes_over(2, 1, 3, true, true, true), "another Chrome window was used last: left alone");
        assert!(!takes_over(2, 1, 1, true, false, true), "a window that was open already, which Matt went back to");
        assert!(!takes_over(2, 1, 1, false, true, true), "not Chrome");
        assert!(!takes_over(1, 1, 1, true, true, true), "the panel's own window");
    }
}
