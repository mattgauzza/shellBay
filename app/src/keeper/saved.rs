use crate::base::{home::write_whole, now, types::{Session, Status}};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}};

const CLOSED_MAX: usize = 500;

/// The saved list of sessions. Written on every change, with the copy before it kept.
pub fn read(home: &Path) -> Vec<Session> {
    let (file, before) = (home.join("sessions.json"), home.join("sessions.previous.json"));
    let list = |f: &PathBuf| -> Option<Vec<Session>> {
        let m: Value = serde_json::from_str(&fs::read_to_string(f).ok()?).ok()?;
        Some(m["sessions"].as_array()?.iter().filter_map(|s| serde_json::from_value::<Session>(s.clone()).ok()).filter(|s| !s.id.is_empty()).collect())
    };
    let mut all = list(&file).unwrap_or_else(|| {
        if file.exists() { let _ = fs::rename(&file, home.join(format!("sessions.damaged-{}.json", now()))); }
        list(&before).unwrap_or_default()
    });
    for s in &mut all {
        s.interrupted |= s.ended_at.is_none();
        s.ended_at.get_or_insert_with(now);
        s.status = Status::Ended;
    }
    all
}
pub fn write(home: &Path, all: &[Session]) -> std::io::Result<()> {
    let (file, mut closed) = (home.join("sessions.json"), all.iter().filter(|s| !s.open).collect::<Vec<_>>());
    closed.sort_by_key(|s| std::cmp::Reverse(s.closed_at));
    closed.truncate(CLOSED_MAX);
    let text = json!({ "version": 1, "sessions": all.iter().filter(|s| s.open).chain(closed).collect::<Vec<_>>() }).to_string();
    let _ = fs::copy(&file, home.join("sessions.previous.json"));
    write_whole(&file, &text)
}
