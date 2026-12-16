//! Where the history is kept, and moving it.
use super::db::Done;
use crate::{base::home::write_whole, re};
use std::{fs, path::{Path, PathBuf}};

/// What belongs to the history, and nothing else in that folder.
const MINE: [&str; 3] = ["history.db", "copies", "backups"];
const NAME: &str = "shellBay history";
const SYNCED: &str = "That folder is synced, so your history would leave this PC. Choose another one.";
const NETWORK: &str = "The history cannot be kept on a network drive";

fn same(a: &Path, b: &Path) -> bool {
    let plain = |p: &Path| std::path::absolute(p).unwrap_or_else(|_| p.into()).display().to_string().trim_end_matches('\\').to_lowercase();
    plain(a) == plain(b)
}
fn synced(p: &str) -> bool { p.split(['\\', '/']).any(|x| re!(r"(?i)^(onedrive( - .+)?|dropbox( \(.+\))?|google ?drive|my drive|icloud ?drive|box( sync)?|pcloud ?drive|mega)$").is_match(x).unwrap_or(true)) }

/// Why the history cannot be kept in this folder, or None when it can.
pub fn refuse(dir: &Path) -> Option<&'static str> {
    let text = dir.display().to_string();
    if !dir.is_absolute() { return Some("Choose a folder on this PC") }
    if synced(&text) { return Some(SYNCED) }
    if text.starts_with(r"\\") { return Some(NETWORK) }
    let Ok(real) = fs::canonicalize(dir) else { return Some("That folder does not exist") };
    if !real.is_dir() { return Some("That is not a folder") }
    // a drive letter or a link can lead to one as well
    let real = real.display().to_string();
    if real.starts_with(r"\\?\UNC\") { return Some(NETWORK) }
    synced(&real).then_some(SYNCED)
}

/// Where the history is. A folder that was chosen and is missing is an error: starting an empty one would look like a loss.
pub fn find(home: &Path) -> Done<PathBuf> {
    let Ok(dir) = fs::read_to_string(home.join("history-folder.txt")) else { return Ok(home.into()) };
    let dir = PathBuf::from(dir.trim());
    if dir.join(MINE[0]).exists() { Ok(dir) } else { Err(format!("The history folder {} is not there", dir.display()).into()) }
}

fn copy(from: &Path, to: &Path) -> Done<()> {
    if from.is_dir() {
        fs::create_dir(to)?;
        for e in fs::read_dir(from)? { let e = e?; copy(&e.path(), &to.join(e.file_name()))? }
        return Ok(());
    }
    let n = fs::copy(from, to)?;
    fs::OpenOptions::new().write(true).open(to)?.sync_all()?; // the old one is removed later, so this one must really be on the disk
    if n == fs::metadata(from)?.len() { Ok(()) } else { Err(format!("{} was not copied whole", from.display()).into()) }
}

/// Copies the history to a new folder. Nothing may write to it meanwhile. The old one is removed at the next start, once the new one has opened.
pub fn move_to(home: &Path, from: &Path, to: &Path) -> Done<PathBuf> {
    if let Some(why) = refuse(to) { return Err(why.into()) }
    let dir = to.join(NAME);
    if same(&dir, from) || same(to, from) { return Err("It is there already".into()) }
    if dir.exists() { return Err("There is already a shellBay history in that folder".into()) }
    fs::create_dir(&dir)?;
    let done = MINE.iter().filter(|m| from.join(m).exists()).try_for_each(|m| copy(&from.join(m), &dir.join(m))).and_then(|()| {
        fs::write(home.join("history-old.txt"), from.display().to_string())?;
        Ok(write_whole(&home.join("history-folder.txt"), &dir.display().to_string())?)
    });
    if let Err(e) = done { let _ = fs::remove_dir_all(&dir); return Err(e) }
    Ok(dir)
}

/// Removes the history from the folder it was moved out of. Call it once the new one is open.
pub fn remove_old(home: &Path, now: &Path) {
    let note = home.join("history-old.txt");
    let Ok(old) = fs::read_to_string(&note) else { return };
    let old = PathBuf::from(old.trim());
    if old.is_absolute() && !same(&old, now) {
        for m in MINE.iter().chain(&["history.db-wal", "history.db-shm"]) { let f = old.join(m); let _ = if f.is_dir() { fs::remove_dir_all(f) } else { fs::remove_file(f) }; }
        if old.file_name().is_some_and(|n| n == NAME) { let _ = fs::remove_dir(&old); } // it stays when something else is in it
    }
    let _ = fs::remove_file(note);
}
