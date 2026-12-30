pub mod aal;
pub mod activity;
pub mod asked;
pub mod home;
pub mod logs;
pub mod project;
pub mod start;
pub mod text;
pub mod types;
pub mod win;
pub mod wire;

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// Every program on PATH with one of these names, as where.exe finds them, folder by folder. where.exe takes a second for a dozen names.
pub fn on_path(names: &[&str]) -> Vec<std::path::PathBuf> { on_path_in(&std::env::var_os("PATH").unwrap_or_default(), names) }
fn on_path_in(path: &std::ffi::OsStr, names: &[&str]) -> Vec<std::path::PathBuf> {
    let mut seen = std::collections::HashSet::new();
    let folders: Vec<_> = std::env::split_paths(path).filter(|d| d.is_absolute() && seen.insert(d.to_string_lossy().trim_end_matches('\\').to_lowercase()) && d.is_dir()).collect();
    // a program from the Microsoft Store is a link that cannot be followed, so the link itself counts
    names.iter().flat_map(|n| folders.iter().flat_map(move |d| ["com", "exe", "bat", "cmd"].map(|e| d.join(format!("{n}.{e}"))))).filter(|f| f.symlink_metadata().is_ok_and(|m| !m.is_dir())).collect()
}

#[cfg(test)]
#[test]
fn programs_are_found_on_path() {
    let home = std::env::temp_dir().join(format!("shellbay-test-on-path-{}", std::process::id()));
    let (a, b) = (home.join("a"), home.join("b"));
    for d in [&a, &b] { std::fs::create_dir_all(d).unwrap() }
    for f in [a.join("codex"), a.join("codex.cmd"), b.join("codex.exe"), b.join("claude.cmd")] { std::fs::write(f, "").unwrap() }
    std::fs::create_dir_all(a.join("claude.exe")).unwrap();
    let path = std::env::join_paths([a.clone(), home.join("gone"), "here".into(), b.clone(), a.clone()]).unwrap();
    assert_eq!(on_path_in(&path, &["claude", "codex", "aider"]), [b.join("claude.cmd"), a.join("codex.cmd"), b.join("codex.exe")]);
    std::fs::remove_dir_all(home).unwrap();
}

/// A pattern that is compiled once.
#[macro_export]
macro_rules! re {
    ($p:expr) => {{
        static R: std::sync::LazyLock<fancy_regex::Regex> = std::sync::LazyLock::new(|| fancy_regex::Regex::new($p).unwrap());
        &*R
    }};
}
