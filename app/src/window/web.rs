//! ChatGPT and Gemini in a tab, used by the person as in any browser. shellBay puts a question in the address where the site
//! takes one, and otherwise neither reads nor changes what is on the page.
use super::{open, windows::Box2};
use std::{collections::HashMap, path::Path, sync::{Mutex, atomic::{AtomicU32, Ordering::Relaxed}}};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, webview::NewWindowResponse};
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

/// The site, where it begins, and the address that takes a question.
const SITES: [(&str, &str, Option<&str>); 2] = [("chatgpt", "https://chatgpt.com/", Some("https://chatgpt.com/?q=")), ("gemini", "https://gemini.google.com/app", None)];
/// Every page of a website has a label that begins like this. Nothing of shellBay listens to one.
pub const LABEL: &str = "site-";

#[derive(Clone)]
struct Open { label: String, parent: String, hwnd: isize }
static OPEN: Mutex<Option<HashMap<String, Open>>> = Mutex::new(None);
static MADE: AtomicU32 = AtomicU32::new(0);

/// Tests use a page of their own instead.
fn instead() -> Option<String> { std::env::var("SHELLBAY_SITE").ok().filter(|v| !v.is_empty()) }
fn address(site: &str, question: &str) -> Option<Url> {
    let (_, first, asks) = SITES.iter().find(|s| s.0 == site)?;
    if let Some(own) = instead() { let mut u = Url::parse(&own).ok()?; u.query_pairs_mut().append_pair("site", site).append_pair("q", question); return Some(u) }
    match asks { Some(a) if !question.is_empty() => { let mut u = Url::parse(a).ok()?; u.query_pairs_mut().clear().append_pair("q", &question.chars().take(4000).collect::<String>()); Some(u) } _ => Url::parse(first).ok() }
}
fn there(app: &AppHandle, site: &str, parent: &str) -> Option<(WebviewWindow, isize)> {
    let o = OPEN.lock().unwrap().as_ref()?.get(site).cloned()?;
    Some((app.get_webview_window(&o.label).filter(|_| o.parent == parent)?, o.hwnd))
}

/// Opens a site over a part of the window, or asks it something new. Must not be called on the main thread.
pub fn show(window: &WebviewWindow, home: &Path, site: &str, question: &str) -> Result<(), String> {
    let (app, url) = (window.app_handle(), address(site, question).ok_or("That site is not known")?);
    if let Some((w, _)) = there(app, site, window.label()) { return if question.is_empty() { Ok(()) } else { w.navigate(url).map_err(|e| e.to_string()) } }
    close(app, site);
    let label = format!("{LABEL}{site}-{}", MADE.fetch_add(1, Relaxed));
    let test = instead().is_some();
    // a folder of its own, so a website shares nothing with shellBay's own page
    let w = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url)).parent_raw(window.hwnd().map_err(|e| e.to_string())?).decorations(false).visible(false).focused(false).data_directory(home.join("sites"))
        .on_navigation(move |u| u.scheme() == "https" || u.as_str() == "about:blank" || (test && u.scheme() == "http"))
        .on_new_window(|u, _| { open::browse(u.as_str()); NewWindowResponse::Deny }).build().map_err(|e| e.to_string())?;
    let hwnd = w.hwnd().map_err(|e| e.to_string())?.0 as isize;
    OPEN.lock().unwrap().get_or_insert_default().insert(site.into(), Open { label, parent: window.label().into(), hwnd });
    Ok(())
}
/// Where a site is in its window, in real pixels. Without a place it is out of sight and goes on.
pub fn place(window: &WebviewWindow, site: &str, at: Option<Box2>) {
    let Some((_, hwnd)) = there(window.app_handle(), site, window.label()) else { return };
    unsafe {
        match at.filter(|b| b.width > 0 && b.height > 0) {
            Some(b) => { SetWindowPos(hwnd as HWND, HWND_TOP, b.x, b.y, b.width, b.height, SWP_NOACTIVATE | SWP_SHOWWINDOW); }
            None => { ShowWindow(hwnd as HWND, SW_HIDE); }
        }
    }
}
pub fn go(window: &WebviewWindow, site: &str, to: &str) {
    let Some((w, _)) = there(window.app_handle(), site, window.label()) else { return };
    let _ = match to { "back" => w.eval("history.back()"), "again" => w.reload(), "new" => address(site, "").map_or(Ok(()), |u| w.navigate(u)), _ => { if let Ok(u) = w.url() { open::browse(u.as_str()) } Ok(()) } };
}
pub fn close(app: &AppHandle, site: &str) {
    let gone = OPEN.lock().unwrap().as_mut().and_then(|o| o.remove(site));
    if let Some(w) = gone.and_then(|o| app.get_webview_window(&o.label)) { let _ = w.destroy(); }
}

#[test]
fn a_question_goes_into_the_address_where_that_works() {
    assert_eq!(address("chatgpt", "a & b?\nc").unwrap().as_str(), "https://chatgpt.com/?q=a+%26+b%3F%0Ac");
    assert_eq!(address("gemini", "a").unwrap().as_str(), "https://gemini.google.com/app");
    assert!(address("https://example.com", "").is_none());
}
