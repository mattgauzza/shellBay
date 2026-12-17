//! Notices a terminal, or one of shellBay's own windows, being dragged onto a window with a list.
use super::Shell;
use serde_json::{Value, json};
use std::{mem::zeroed, sync::Arc, time::Duration};
use windows_sys::Win32::{Foundation::{HWND, POINT, RECT}, UI::{HiDpi::GetDpiForWindow, Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON}, WindowsAndMessaging::*}};

const EVERY: Duration = Duration::from_millis(50);
pub const TERMINALS: [&str; 5] = ["CASCADIA_HOSTING_WINDOW_CLASS", "ConsoleWindowClass", "mintty", "org.wezfurlong.wezterm", "VirtualConsoleClass"];
/// In real pixels: a title bar with tabs on a sharp screen, and how far counts as dragging.
const BAR: i32 = 64;
const SLIP: i32 = 30;

#[derive(Clone, Copy)]
pub struct Mouse { pub down: bool, x: i32, y: i32 }
pub fn mouse() -> Mouse { unsafe { let mut p: POINT = zeroed(); GetCursorPos(&mut p); Mouse { down: GetAsyncKeyState(VK_LBUTTON as i32) < 0, x: p.x, y: p.y } } }

struct Top { id: isize, terminal: bool, title: String, top: i32 }
pub fn text(of: HWND, f: unsafe extern "system" fn(HWND, *mut u16, i32) -> i32) -> String { let mut b = [0u16; 512]; let n = unsafe { f(of, b.as_mut_ptr(), 512) }; String::from_utf16_lossy(&b[..n.max(0) as usize]) }
/// The program window under the pointer.
fn top(m: Mouse) -> Option<Top> {
    unsafe {
        let w = GetAncestor(WindowFromPoint(POINT { x: m.x, y: m.y }), GA_ROOT);
        let mut r: RECT = zeroed();
        (!w.is_null() && GetWindowRect(w, &mut r) != 0).then(|| Top { id: w as isize, terminal: TERMINALS.contains(&text(w, GetClassNameW).as_str()), title: text(w, GetWindowTextW), top: r.top })
    }
}

/// Follows the mouse from a press on a terminal's title bar or tab.
/// Windows Terminal does not move its window when a tab is dragged, so the mouse is what counts.
#[derive(Default)]
struct Gesture { held: bool, from: Option<From> }
struct From { x: i32, y: i32, id: isize, title: String, moved: bool }
impl Gesture {
    /// True in the answer means it was let go.
    fn next(&mut self, m: Mouse, grab: impl FnOnce() -> Option<Top>) -> Option<(bool, isize)> {
        if m.down && !self.held { self.from = grab().filter(|g| m.y >= g.top - 8 && m.y < g.top + BAR).map(|g| From { x: m.x, y: m.y, id: g.id, title: g.title, moved: false }) }
        self.held = m.down;
        let f = self.from.as_mut()?;
        f.moved |= m.down && (m.x - f.x).pow(2) + (m.y - f.y).pow(2) > SLIP * SLIP;
        f.moved.then_some((!m.down, f.id))
    }
}

/// The window with a list that the pointer is over.
#[derive(Default)]
struct Over(Option<String>);
impl Over {
    fn leave(&mut self, shell: &Shell) { if let Some(l) = self.0.take() { shell.windows.tell(&l, &json!({ "t": "drag", "x": null })) } }
    fn update(&mut self, shell: &Shell, lists: &[(String, isize)], m: Mouse, drop: bool, mut what: Value) {
        let at = lists.iter().find_map(|(label, w)| unsafe {
            let mut r: RECT = zeroed();
            (GetWindowRect(*w as HWND, &mut r) != 0 && m.x >= r.left && m.x < r.right && m.y >= r.top && m.y < r.bottom).then(|| (label.clone(), { let by = 96. / f64::from(GetDpiForWindow(*w as HWND).max(96)); (f64::from(m.x - r.left) * by, f64::from(m.y - r.top) * by) }))
        });
        if drop || self.0 != at.as_ref().map(|a| a.0.clone()) { self.leave(shell) }
        let Some((label, (x, y))) = at else { return };
        what["t"] = if drop { "drop" } else { "drag" }.into();
        what["x"] = x.into();
        what["y"] = y.into();
        shell.windows.tell(&label, &what);
        if !drop { self.0 = Some(label) }
    }
}

pub fn watch(shell: Arc<Shell>) {
    let (mut gesture, mut over) = (Gesture::default(), Over::default());
    loop {
        std::thread::sleep(EVERY);
        let lists = shell.windows.lists();
        if lists.is_empty() { continue }
        let m = mouse();
        let own = shell.moving.lock().unwrap().clone();
        if let Some(own) = own {
            if !m.down { *shell.moving.lock().unwrap() = None }
            let main: Vec<_> = lists.into_iter().filter(|l| l.0.starts_with("main")).collect();
            over.update(&shell, &main, m, !m.down, json!({ "title": "", "own": own }));
            continue;
        }
        let Some((drop, id)) = gesture.next(m, || top(m).filter(|t| t.terminal)) else { continue };
        // a press on another tab changes the window's title a moment later
        if let Some(f) = gesture.from.as_mut() && !drop { let t = text(id as HWND, GetWindowTextW); if !t.is_empty() { f.title = t } }
        // not when some other program's window is in front of shellBay there
        let clear = top(m).is_some_and(|t| t.terminal || lists.iter().any(|l| l.1 == t.id));
        let title = gesture.from.as_ref().map_or_else(String::new, |f| f.title.clone());
        if clear { over.update(&shell, &lists, m, drop, json!({ "title": title })) } else { over.leave(&shell) }
        if drop { gesture.from = None }
    }
}

#[test]
fn only_a_real_drag_by_the_title_bar_counts() {
    let grab = || Some(Top { id: 7, terminal: true, title: "Fix".into(), top: 100 });
    let m = |down, x, y| Mouse { down, x, y };
    let mut g = Gesture::default();
    assert_eq!(g.next(m(true, 50, 110), grab), None);
    assert_eq!(g.next(m(true, 60, 112), grab), None);
    assert_eq!(g.next(m(true, 200, 300), grab), Some((false, 7)));
    assert_eq!(g.next(m(false, 200, 300), grab), Some((true, 7)));
    let mut g = Gesture::default();
    assert_eq!(g.next(m(true, 50, 400), grab), None); // inside the terminal, where dragging selects text
    assert_eq!(g.next(m(true, 250, 400), grab), None);
}
