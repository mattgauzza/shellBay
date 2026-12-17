//! Files that are pasted or dropped into a message. A browser gives their contents and not where they are, so a copy is kept for the agent to read.
use base64::Engine;
use std::{fs, path::{Path, PathBuf}, time::{Duration, SystemTime}};

const MOST: usize = 50 << 20;
const KEPT: Duration = Duration::from_secs(30 * 24 * 3600);

/// A name that is safe in any folder, with what it is at the end.
fn tidy(name: &str) -> String {
    let n: String = name.chars().map(|c| if c.is_alphanumeric() || "._-".contains(c) { c } else { '-' }).collect();
    let n = n.trim_matches(['.', '-']);
    let (stem, kind) = n.rsplit_once('.').unwrap_or((n, ""));
    let stem: String = stem.trim_matches('-').chars().take(40).collect();
    let kind: String = kind.chars().take(8).collect();
    match (stem.is_empty(), kind.is_empty()) { (true, true) => "picture.png".into(), (true, false) => format!("file.{kind}"), (false, true) => stem, (false, false) => format!("{stem}.{kind}") }
}

/// Keeps a copy in `folder` and gives back where it is. Copies older than a month go.
pub fn keep(folder: &Path, name: &str, data: &str) -> Result<PathBuf, String> {
    if data.len() > MOST / 3 * 4 + 4 { return Err("That file is larger than 50 MB. Use the plus button to choose it instead.".into()) }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| "That file could not be read")?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    if let Ok(all) = fs::read_dir(folder) {
        for f in all.flatten() { if f.metadata().and_then(|m| m.modified()).is_ok_and(|t| SystemTime::now().duration_since(t).unwrap_or_default() > KEPT) { let _ = fs::remove_file(f.path()); } }
    }
    let at = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_millis();
    let file = folder.join(format!("{at}-{}", tidy(name)));
    fs::OpenOptions::new().write(true).create_new(true).open(&file).and_then(|mut f| std::io::Write::write_all(&mut f, &bytes)).map_err(|e| e.to_string())?;
    Ok(file)
}

/// A picture on this PC, to be shown in a chat.
pub fn picture(file: &Path) -> Option<String> {
    let kind = match file.extension()?.to_str()?.to_lowercase().as_str() { "png" => "png", "jpg" | "jpeg" => "jpeg", "gif" => "gif", "webp" => "webp", "bmp" => "bmp", _ => return None };
    if fs::metadata(file).ok()?.len() > 20 << 20 { return None }
    Some(format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(fs::read(file).ok()?)))
}

/// Files that were copied in Explorer.
pub fn copied() -> Vec<PathBuf> { arboard::Clipboard::new().and_then(|mut c| c.get().file_list()).unwrap_or_default() }

#[test]
fn a_copy_is_kept_with_a_safe_name() {
    let dir = std::env::temp_dir().join(format!("sb-attach-{}", std::process::id()));
    let f = keep(&dir, "my report (final)?.PDF", "aGVsbG8=").unwrap();
    assert!(f.file_name().unwrap().to_string_lossy().ends_with("-my-report--final.PDF"), "{f:?}");
    assert_eq!(fs::read(&f).unwrap(), b"hello");
    assert!(tidy("").ends_with(".png") && tidy("..\\..\\x.exe") == "x.exe" && tidy("notes") == "notes");
    assert!(keep(&dir, "a.png", "not base64!").is_err());
    let _ = fs::remove_dir_all(dir);
}
