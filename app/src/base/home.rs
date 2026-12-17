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
pub struct Homes { pub claude: PathBuf, /** Claude's folders for other accounts. */ pub more: Vec<PathBuf>, pub codex: PathBuf, pub copilot: PathBuf }
pub fn homes() -> Homes {
    let own = |name: &str, folder: &str| env::var_os(name).filter(|v| !v.is_empty()).map_or_else(|| user_folder().join(folder), PathBuf::from);
    let claude = own("CLAUDE_CONFIG_DIR", ".claude");
    Homes { more: accounts(&claude), claude, codex: own("CODEX_HOME", ".codex"), copilot: own("COPILOT_HOME", ".copilot") }
}
/// A second Claude account has a folder of its own, set with CLAUDE_CONFIG_DIR. It is found when it is beside the first and named after it, such as .claude-work.
fn accounts(claude: &Path) -> Vec<PathBuf> {
    let (Some(beside), Some(name)) = (claude.parent(), claude.file_name().and_then(|n| n.to_str())) else { return vec![] };
    let first = stem(name);
    let mut out: Vec<PathBuf> = fs::read_dir(beside).into_iter().flatten().flatten().map(|e| e.path())
        .filter(|p| p != claude && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| stem(n).eq_ignore_ascii_case(first)) && p.join("projects").is_dir()).collect();
    out.sort();
    out
}
fn stem(name: &str) -> &str { name.split_once(['-', '_']).map_or(name, |n| n.0) }
impl Homes {
    /// Claude's folders, the usual one first.
    pub fn claudes(&self) -> impl Iterator<Item = &PathBuf> { std::iter::once(&self.claude).chain(&self.more) }
    pub fn names(&self) -> Vec<String> { self.more.iter().filter_map(|d| Some(self.account(d)?.1)).collect() }
    /// Who is signed in to each account, by its name. The first has none. Claude writes this down itself, and nothing else in that file is used.
    pub fn signed_in(&self) -> std::collections::BTreeMap<String, String> {
        let email = |dir: &PathBuf| {
            // the usual folder has its settings beside it, the others inside
            let beside = (dir.file_name()? == ".claude").then(|| dir.with_file_name(".claude.json"));
            std::iter::once(dir.join(".claude.json")).chain(beside).find_map(|f| serde_json::from_slice::<serde_json::Value>(&fs::read(f).ok()?).ok()?["oauthAccount"]["emailAddress"].as_str().map(str::to_owned))
        };
        self.claudes().filter_map(|d| Some((self.account(d).map_or_else(String::new, |a| a.1), email(d)?))).collect()
    }
    pub fn of_account(&self, name: &str) -> Option<&PathBuf> { self.more.iter().find(|d| self.account(d).is_some_and(|a| a.1 == name)) }
    /// Makes the folder for another account. Claude asks to sign in when it first runs there.
    pub fn add_account(&self, name: &str) -> Result<(), String> {
        if !crate::re!(r"^[a-z0-9][a-z0-9-]{0,29}$").is_match(name).unwrap_or(false) { return Err("Use small letters, numbers and hyphens for the name".into()) }
        let first = self.claude.file_name().and_then(|n| n.to_str()).map_or(".claude", stem);
        let dir = self.claude.with_file_name(format!("{first}-{name}"));
        if dir.join("projects").is_dir() { return Err("There is an account with this name already".into()) }
        fs::create_dir_all(dir.join("projects")).map_err(|e| format!("Its folder could not be made: {e}"))
    }
    /// The folder of another account that a file is in, and what that account is called.
    pub fn account(&self, file: &Path) -> Option<(&PathBuf, String)> {
        let dir = self.more.iter().find(|d| file.starts_with(d))?;
        let name = dir.file_name()?.to_str()?;
        Some((dir, name.split_once(['-', '_']).map_or("main", |n| n.1).into()))
    }
}

#[test]
fn other_claude_accounts_are_found_beside_the_first() {
    let dir = env::temp_dir().join(format!("shellbay-test-accounts-{}", std::process::id()));
    for d in [".claude", ".claude-personal", ".claudette", ".claude-data"] { fs::create_dir_all(dir.join(d)).unwrap() }
    for d in [".claude", ".claude-personal", ".claudette"] { fs::create_dir_all(dir.join(d).join("projects")).unwrap() }
    let of = |n: &str| { let claude = dir.join(n); Homes { more: accounts(&claude), claude, codex: dir.join("x"), copilot: dir.join("x") } };
    assert_eq!(of(".claude").more, [dir.join(".claude-personal")]);
    assert_eq!(of(".claude").account(&dir.join(".claude-personal").join("projects").join("a")).unwrap().1, "personal");
    assert!(of(".claude").account(&dir.join(".claude").join("projects")).is_none());
    assert_eq!(of(".claude-personal").more, [dir.join(".claude")], "also when the second one is in use");
    of(".claude").add_account("work").unwrap();
    fs::write(dir.join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"a@example.com"}}"#).unwrap();
    fs::write(dir.join(".claude-personal").join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"b@example.com"}}"#).unwrap();
    assert_eq!(of(".claude").signed_in().into_iter().collect::<Vec<_>>(), [("".into(), "a@example.com".to_owned()), ("personal".into(), "b@example.com".into())]);
    assert_eq!(of(".claude").names(), ["personal", "work"]);
    assert!(["work", "..", "a/b", "", "A"].iter().all(|n| of(".claude").add_account(n).is_err()));
    fs::remove_dir_all(dir).unwrap();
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
