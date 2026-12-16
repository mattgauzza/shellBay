//! The tray icon and Windows notifications.
use super::Shell;
use crate::base::{text::clean_line, types::{Session, Status}};
use std::{collections::HashMap, sync::{Arc, Mutex}};
use tauri::{AppHandle, Wry, image::Image, menu::{Menu, MenuItem, PredefinedMenuItem}, tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent}};
use tauri_winrt_notification::Toast;

const APP: &str = "com.gauzza.shellbay";

pub struct Tray { icon: TrayIcon, before: Mutex<HashMap<String, Status>>, drawn: Mutex<Vec<(String, String)>> }

fn menu(app: &AppHandle, waiting: &[(String, String)]) -> tauri::Result<Menu<Wry>> {
    let m = Menu::new(app)?;
    m.append(&MenuItem::with_id(app, "open", "Open shellBay", true, None::<&str>)?)?;
    if !waiting.is_empty() { m.append(&PredefinedMenuItem::separator(app)?)? }
    for (id, title) in waiting.iter().take(9) { m.append(&MenuItem::with_id(app, format!("show {id}"), format!("Needs you: {}", title.replace('&', "&&")), true, None::<&str>)?)? }
    m.append(&PredefinedMenuItem::separator(app)?)?;
    m.append(&MenuItem::with_id(app, "quit", "Quit and end all sessions", true, None::<&str>)?)?;
    Ok(m)
}

impl Tray {
    pub fn start(app: &AppHandle) -> tauri::Result<Self> {
        name_for_notifications();
        let away = |f: fn(Arc<Shell>)| { let f = f; move |app: &AppHandle| { let s = super::shell(app); std::thread::spawn(move || f(s)); } };
        let (open, quit, click) = (away(|s| s.open(None)), away(|s| s.quit()), away(|s| s.open(None)));
        let icon = TrayIconBuilder::new().icon(Image::from_bytes(include_bytes!("../../../resources/tray.ico"))?).tooltip("shellBay").menu(&menu(app, &[])?).show_menu_on_left_click(false)
            .on_menu_event(move |app, e| match e.id().as_ref() {
                "open" => open(app),
                "quit" => quit(app),
                id => if let Some(id) = id.strip_prefix("show ") { let (s, id) = (super::shell(app), id.to_owned()); std::thread::spawn(move || s.open(Some(&id))); },
            })
            .on_tray_icon_event(move |t, e| if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e { click(t.app_handle()) }).build(app)?;
        if super::shell(app).windows.quiet { let _ = icon.set_visible(false); }
        Ok(Self { icon, before: Mutex::default(), drawn: Mutex::default() })
    }

    /// Must not be called with a lock held, or on the main thread.
    pub fn draw(&self, app: &AppHandle, sessions: &[Session]) {
        let waiting: Vec<_> = sessions.iter().filter(|s| s.open && s.status == Status::NeedsYou).map(|s| (s.id.clone(), clean_line(&s.title, 50))).collect();
        { let mut d = self.drawn.lock().unwrap(); if *d == waiting { return } *d = waiting.clone(); }
        let tip = match waiting.len() { 0 => "shellBay".into(), 1 => "shellBay: 1 session needs you".into(), n => format!("shellBay: {n} sessions need you") };
        let _ = self.icon.set_tooltip(Some(tip));
        let _ = self.icon.set_menu(menu(app, &waiting).ok());
    }

    /// Called for each change. The first time a session is seen says nothing.
    pub fn changed(&self, shell: &Arc<Shell>, s: &Session, first: bool) {
        let was = self.before.lock().unwrap().insert(s.id.clone(), s.status);
        if first || was == Some(s.status) || s.status != Status::NeedsYou || !s.open || shell.windows.quiet || shell.windows.looking_at(&s.id) { return }
        let (title, note, id, shell) = (clean_line(&s.title, 60), clean_line(&s.note, 160), s.id.clone(), shell.clone());
        let _ = Toast::new(APP).title(&title).text1(if note.is_empty() { "It is waiting for you" } else { &note }).on_activated(move |_| {
            let (s, id) = (shell.clone(), id.clone());
            std::thread::spawn(move || s.open(Some(&id)));
            Ok(())
        }).show();
    }
}

/// Windows shows this name and picture on notifications.
fn name_for_notifications() {
    let Ok((key, _)) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).create_subkey(format!(r"Software\Classes\AppUserModelId\{APP}")) else { return };
    let _ = key.set_value("DisplayName", &"shellBay");
    if let Some(i) = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.join("icon.ico"))).filter(|i| i.exists()) { let _ = key.set_value("IconUri", &i.display().to_string()); }
}
