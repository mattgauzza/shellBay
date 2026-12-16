use super::text::{hex, random};
use sha2::{Digest, Sha256};
use std::{env, fs, io, os::windows::process::CommandExt, path::{Path, PathBuf}, process::Command};

pub const NO_WINDOW: u32 = 0x0800_0000;

/// Where everything shellBay writes lives. Tests and development copies must set SHELLBAY_HOME.
/// It is apart from the folder the program is installed in, so that updating or removing that leaves it alone.
pub fn home() -> PathBuf {
    let set = env::var_os("SHELLBAY_HOME").filter(|v| !v.is_empty()).map(PathBuf::from);
    let dir = set.unwrap_or_else(|| env::var_os("LOCALAPPDATA").map_or_else(user_folder, PathBuf::from).join("shellBay data"));
    std::path::absolute(&dir).unwrap_or(dir)
}
pub fn user_folder() -> PathBuf { env::var_os("USERPROFILE").map_or_else(|| PathBuf::from("C:\\"), PathBuf::from) }

/// Where each agent keeps its own files. shellBay only reads there.
pub struct Homes { pub claude: PathBuf, pub codex: PathBuf, pub copilot: PathBuf }
pub fn homes() -> Homes {
    let own = |name: &str, folder: &str| env::var_os(name).filter(|v| !v.is_empty()).map_or_else(|| user_folder().join(folder), PathBuf::from);
    Homes { claude: own("CLAUDE_CONFIG_DIR", ".claude"), codex: own("CODEX_HOME", ".codex"), copilot: own("COPILOT_HOME", ".copilot") }
}

fn user() -> String { env::var("USERNAME").unwrap_or_default() }

/// Each part that answers has a pipe of its own. The keeper's has no name.
pub fn pipe_name(home: &Path, name: &str) -> String {
    let mut key = format!("{}\n{}", user(), home.display().to_string().trim_end_matches('\\').to_lowercase());
    if !name.is_empty() { key += &format!("\n{name}") }
    format!(r"\\.\pipe\shellbay-{}", &hex(&Sha256::digest(key.as_bytes()))[..16])
}

/// The key the parts prove they share. Made on first use, readable only by this user.
pub fn secret(home: &Path) -> io::Result<Vec<u8>> {
    let file = home.join("secret");
    let read = || fs::read(&file).ok().filter(|b| b.len() == 32);
    if let Some(key) = read() { return Ok(key) }
    fs::create_dir_all(home)?;
    let mine = home.join(format!("secret.{}", std::process::id()));
    fs::write(&mine, random(32))?;
    let who = env::var("USERDOMAIN").map_or_else(|_| user(), |d| format!("{d}\\{}", user()));
    let done = Command::new("icacls").arg(&mine).args(["/inheritance:r", "/grant:r", &format!("{who}:F")]).creation_flags(NO_WINDOW).output()?;
    if !done.status.success() { let _ = fs::remove_file(&mine); return Err(io::Error::other("The key could not be protected")) }
    if file.exists() { let _ = fs::remove_file(&file); }
    let _ = fs::hard_link(&mine, &file); // fails if another process got there first, so both end up with the same key
    let _ = fs::remove_file(&mine);
    read().ok_or_else(|| io::Error::other(format!("Could not create {}", file.display())))
}

/// Writes through a second file, so a crash never leaves half of it.
pub fn write_whole(file: &Path, text: impl AsRef<[u8]>) -> io::Result<()> {
    use io::Write;
    let next = file.with_extension("new");
    let mut f = fs::File::create(&next)?;
    f.write_all(text.as_ref())?;
    f.sync_all()?;
    drop(f);
    fs::rename(next, file)
}
