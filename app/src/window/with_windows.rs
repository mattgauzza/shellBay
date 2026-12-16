//! Opening shellBay when the person signs in to Windows. Off unless they turn it on.
use crate::base::start::installed;
use winreg::{RegKey, enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE}};

const PLACE: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "shellBay";

/// None for a copy that is not installed, which must not put itself there.
pub fn on() -> Option<bool> {
    if !installed() { return None }
    Some(RegKey::predef(HKEY_CURRENT_USER).open_subkey(PLACE).and_then(|k| k.get_value::<String, _>(NAME)).is_ok_and(|v| v == line()))
}
pub fn set(on: bool) {
    if !installed() { return }
    let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(PLACE, KEY_READ | KEY_WRITE) else { return };
    let _ = if on { k.set_value(NAME, &line()) } else { k.delete_value(NAME) };
}
fn line() -> String { std::env::current_exe().map(|e| format!("\"{}\"", e.display())).unwrap_or_default() }
