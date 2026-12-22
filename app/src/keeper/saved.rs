use crate::base::{home::write_whole, now, types::{Session, Status}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}};

const CLOSED_MAX: usize = 500;

/// The saved list of sessions, and whether it is the latest. Written on every change, with the copy before it kept.
pub fn read(home: &Path) -> (Vec<Session>, bool) {
    let (file, before) = (home.join("sessions.json"), home.join("sessions.previous.json"));
    let list = |f: &PathBuf| -> Option<Vec<Session>> {
        let m: Value = serde_json::from_str(&patient(f)?).ok()?;
        Some(m["sessions"].as_array()?.iter().filter_map(|s| serde_json::from_value::<Session>(s.clone()).ok()).filter(|s| !s.id.is_empty()).collect())
    };
    let latest = list(&file);
    let whole = latest.is_some();
    let mut all = latest.unwrap_or_else(|| {
        if file.exists() { let _ = fs::rename(&file, home.join(format!("sessions.damaged-{}.json", now()))); }
        list(&before).unwrap_or_default()
    });
    for s in &mut all {
        // a session put to sleep is still asleep, and wakes as it was
        if s.status == Status::Asleep { continue }
        if s.ended_at.is_none() { s.interrupted = true; s.midway = s.status == Status::Working }
        s.ended_at.get_or_insert_with(now);
        s.status = Status::Ended;
    }
    (all, whole)
}
/// A virus scanner can hold a file for a moment, which does not mean it is damaged.
fn patient(f: &Path) -> Option<String> {
    for _ in 0..10 { match fs::read_to_string(f) { Err(e) if f.is_file() && e.kind() != std::io::ErrorKind::InvalidData => std::thread::sleep(std::time::Duration::from_millis(100)), r => return r.ok() } }
    None
}
pub fn write(home: &Path, all: &[Session]) -> std::io::Result<()> {
    let (file, mut closed) = (home.join("sessions.json"), all.iter().filter(|s| !s.open).collect::<Vec<_>>());
    closed.sort_by_key(|s| std::cmp::Reverse(s.closed_at));
    closed.truncate(CLOSED_MAX);
    let text = json!({ "version": 1, "sessions": all.iter().filter(|s| s.open).chain(closed).collect::<Vec<_>>() }).to_string();
    let _ = fs::copy(&file, home.join("sessions.previous.json"));
    write_whole(&file, &text)
}

/// What a command had printed when it ended.
#[derive(Serialize, Deserialize)]
pub struct Screen { pub cols: u16, pub rows: u16, pub data: String, pub text: String }
fn screens(home: &Path) -> PathBuf { home.join("screens") }
fn place(home: &Path, id: &str) -> PathBuf { screens(home).join(format!("{id}.zst")) }
pub fn keep_screen(home: &Path, id: &str, s: &Screen) -> std::io::Result<()> {
    fs::create_dir_all(screens(home))?;
    write_whole(&place(home, id), zstd::encode_all(serde_json::to_vec(s)?.as_slice(), 3)?)
}
pub fn screen(home: &Path, id: &str) -> Option<Screen> {
    uuid::Uuid::parse_str(id).ok()?; // it becomes a file name
    serde_json::from_slice(&zstd::decode_all(fs::File::open(place(home, id)).ok()?).ok()?).ok()
}
pub fn drop_screen(home: &Path, id: &str) { if uuid::Uuid::parse_str(id).is_ok() { let _ = fs::remove_file(place(home, id)); } }
/// Removes what belongs to sessions that are not in the list anymore.
pub fn tidy(home: &Path, all: &[Session]) {
    for f in fs::read_dir(screens(home)).into_iter().flatten().flatten().map(|e| e.path()) { if !f.file_stem().is_some_and(|n| all.iter().any(|s| n == s.id.as_str())) { let _ = fs::remove_file(f); } }
}
