use super::{home::home, wire::{self, Fault, Heard, Peer}, win};
use std::{env, fs, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Command, Stdio}, time::{Duration, Instant, UNIX_EPOCH}};

const DETACHED: u32 = 0x0000_0008 | 0x0000_0200;

/// True for a copy that the installer put in place.
pub fn installed() -> bool { env::current_exe().is_ok_and(|e| e.with_file_name("uninstall.exe").exists()) }

/// Where the keeper of this version runs from. Windows locks a running program, so running it from here lets the installed one be replaced while sessions go on.
pub fn copy_place(home: &Path) -> Option<PathBuf> {
    let me = env::current_exe().ok().filter(|_| installed())?;
    let m = fs::metadata(&me).ok()?;
    let made = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some(home.join("keeper").join(format!("{}-{:x}-{made:x}", env!("CARGO_PKG_VERSION"), m.len())).join("shellbay-keeper.exe"))
}
pub fn own_copy(home: &Path) -> Option<PathBuf> {
    let (file, me) = (copy_place(home)?, env::current_exe().ok()?);
    let dir = file.parent()?;
    for old in fs::read_dir(dir.parent()?).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p != dir) {
        // one that still runs cannot be removed, and stays whole
        if fs::remove_file(old.join("shellbay-keeper.exe")).is_ok() || !old.join("shellbay-keeper.exe").exists() { let _ = fs::remove_dir_all(old); }
    }
    if file.exists() { return Some(file) }
    let part = dir.with_extension("part");
    let _ = fs::remove_dir_all(&part);
    fs::create_dir_all(part.join("conpty")).ok()?;
    for f in ["conpty.dll", "OpenConsole.exe"] { fs::copy(me.with_file_name("conpty").join(f), part.join("conpty").join(f)).ok()?; }
    fs::copy(&me, part.join("shellbay-keeper.exe")).ok()?;
    let _ = fs::rename(&part, dir); // fails when another start got there first
    file.exists().then_some(file)
}

/// Ends this home's sessions and its keeper. The uninstaller does this first.
pub fn quit() {
    let home = home();
    let pipes = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("no threads");
    pipes.block_on(async {
        let (left, mut gone) = tokio::sync::mpsc::unbounded_channel();
        let hear = move |h| if let Heard::Left(_) = h { let _ = left.send(()); };
        let Ok(p) = wire::connect(&home, "", hear).await else { return };
        p.send(&serde_json::json!({ "t": "quit" }));
        let _ = tokio::time::timeout(Duration::from_secs(10), gone.recv()).await;
    });
    std::thread::sleep(Duration::from_millis(500));
    for d in ["keeper", "powershell"] { let _ = fs::remove_dir_all(home.join(d)); }
}

/// Starts the keeper and leaves. Windows can then end the window "and its children" without reaching the keeper.
pub fn starter() {
    let Ok(me) = env::current_exe() else { return };
    let me = own_copy(&home()).unwrap_or(me);
    let _ = Command::new(me).arg("--keeper").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(DETACHED).spawn();
}

/// Connects to this home's keeper, starting one if there is none.
pub async fn ensure_keeper(home: &Path, hear: impl Fn(Heard) + Clone + Send + 'static) -> Result<Peer, Fault> {
    let (end, mut started) = (Instant::now() + Duration::from_secs(10), None::<Instant>);
    loop {
        match wire::connect(home, "", hear.clone()).await {
            Err(Fault::Absent) if Instant::now() < end => {}
            other => return other,
        }
        if started.is_none_or(|s| s.elapsed() > Duration::from_secs(4)) {
            started = Some(Instant::now());
            let _ = fs::create_dir_all(home);
            if let Ok(me) = env::current_exe() { let _ = Command::new(me).arg("--start-keeper").env("SHELLBAY_HOME", home).current_dir(home).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(DETACHED).spawn(); }
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

/// Ends a keeper that cannot be talked to, for example an older version. Only the exact process it recorded.
pub fn stop_keeper() -> bool {
    let read = || -> Option<(u32, u64)> {
        let m: serde_json::Value = serde_json::from_str(&fs::read_to_string(home().join("keeper.json")).ok()?).ok()?;
        Some((m["pid"].as_u64()? as u32, m["began"].as_str()?.parse().ok()?))
    };
    read().is_some_and(|(pid, began)| win::end(pid, began))
}

/// Major, minor and patch of a version such as "0.2.22".
fn parts(v: &str) -> Vec<u64> { v.split('.').map(|n| n.parse().unwrap_or(0)).collect() }
/// True when version a came before version b.
pub fn older(a: &str, b: &str) -> bool { parts(a) < parts(b) }
/// The version of a keeper copy, from its folder, such as keeper\0.2.6-131ba00-6b232c08. None for one run from where it was built.
pub fn copy_version(runs: &str) -> Option<String> {
    let name = Path::new(runs).parent()?.file_name()?.to_str()?;
    let v = name.split('-').next()?;
    (v.split('.').count() == 3 && v.split('.').all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))).then(|| v.to_owned())
}
/// The newest copy of shellBay in this home, when it is newer than this one. The history runs from it, so an update reaches the history without ending the sessions.
pub fn newest_copy(home: &Path) -> Option<PathBuf> {
    let (mut best, mut best_key) = (None, (parts(env!("CARGO_PKG_VERSION")), 0u64));
    for d in fs::read_dir(home.join("keeper")).into_iter().flatten().flatten().map(|e| e.path()) {
        let Some(name) = d.file_name().and_then(|n| n.to_str()).map(str::to_owned) else { continue };
        let file = d.join("shellbay-keeper.exe");
        if name.ends_with(".part") || !file.exists() { continue }
        let mut bits = name.split('-');
        let key = (parts(bits.next().unwrap_or("")), bits.nth(1).and_then(|m| u64::from_str_radix(m, 16).ok()).unwrap_or(0));
        if key > best_key { best_key = key; best = Some(file) }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_version_a_keeper_runs_is_read_from_its_folder() {
        assert_eq!(copy_version(r"C:\h\keeper\0.2.6-131ba00-6b232c08\shellbay-keeper.exe"), Some("0.2.6".into()));
        assert_eq!(copy_version(r"M:\shellbay-rust\app\target\debug\shellbay.exe"), None, "one run from where it was built has no version to compare");
    }
    #[test]
    fn versions_are_compared_by_number() {
        assert!(older("0.2.6", "0.2.22"));
        assert!(!older("0.2.22", "0.2.22"));
        assert!(!older("0.3.0", "0.2.99"));
    }
    #[test]
    fn the_history_runs_from_the_newest_copy() {
        let home = std::env::temp_dir().join(format!("sb-newest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let put = |d: &str| { fs::create_dir_all(home.join("keeper").join(d)).unwrap(); fs::write(home.join("keeper").join(d).join("shellbay-keeper.exe"), "").unwrap() };
        assert_eq!(newest_copy(&home), None);
        put("0.0.1-10-5");
        assert_eq!(newest_copy(&home), None, "not one older than this shellBay");
        put("99.0.1-10-5"); put("99.0.1-10-9"); put("99.0.10-10-1.part");
        assert_eq!(newest_copy(&home), Some(home.join("keeper").join("99.0.1-10-9").join("shellbay-keeper.exe")));
        put("99.0.10-10-1");
        assert_eq!(newest_copy(&home), Some(home.join("keeper").join("99.0.10-10-1").join("shellbay-keeper.exe")));
        let _ = fs::remove_dir_all(&home);
    }
}
