//! The servers named in the person's own SSH settings. shellBay keeps no passwords or keys, and never changes these files.
use crate::{base::home::user_folder, re};
use std::{fs, path::{Path, PathBuf}};

/// SHELLBAY_SSH_CONFIG is for the tests.
fn settings() -> PathBuf { std::env::var_os("SHELLBAY_SSH_CONFIG").map_or_else(|| user_folder().join(".ssh").join("config"), PathBuf::from) }
pub fn hosts() -> Vec<String> { let mut out = vec![]; read(&settings(), 0, &mut out); out }

fn read(file: &Path, deep: usize, out: &mut Vec<String>) {
    let Ok(text) = fs::read_to_string(file) else { return };
    for l in text.lines() {
        let Some(m) = re!(r"(?i)^\s*(host|include)(?:\s*=\s*|\s+)(.+?)\s*$").captures(l).ok().flatten() else { continue };
        for w in m[2].split_whitespace().map(|w| w.trim_matches('"')) {
            if m[1].eq_ignore_ascii_case("host") {
                // patterns are rules for several servers, not a server
                if !w.contains(['*', '?', '!']) && !out.iter().any(|h| h == w) && out.len() < 500 { out.push(w.into()) }
            } else if deep < 4 { for f in included(file, w) { read(&f, deep + 1, out) } }
        }
    }
}
/// The files an Include line names. Only the last part may have a star in it.
fn included(from: &Path, name: &str) -> Vec<PathBuf> {
    let path = match name.strip_prefix("~/") { Some(rest) => user_folder().join(rest), None => from.parent().unwrap_or(Path::new("")).join(name) };
    let last = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let Some((a, b)) = last.split_once('*') else { return vec![path] };
    let mut all: Vec<PathBuf> = fs::read_dir(path.parent().unwrap_or(Path::new(""))).into_iter().flatten().flatten().filter(|e| { let n = e.file_name().to_string_lossy().into_owned(); n.len() >= a.len() + b.len() && n.starts_with(a) && n.ends_with(b) }).map(|e| e.path()).collect();
    all.sort();
    all
}

#[test]
fn servers_come_from_the_settings_and_what_they_include() {
    let dir = std::env::temp_dir().join(format!("shellbay-test-ssh-{}", std::process::id()));
    fs::create_dir_all(dir.join("more")).unwrap();
    fs::write(dir.join("config"), "Include more/*.conf\n# Host no\nHost box *.corp\n  HostName 10.0.0.1\nhost=web \"api\"\nHost *\nMatch host x\n").unwrap();
    fs::write(dir.join("more").join("a.conf"), "Host first box\nInclude ../config\n").unwrap();
    let mut out = vec![];
    read(&dir.join("config"), 0, &mut out);
    assert_eq!(out, ["first", "box", "web", "api"]);
    fs::remove_dir_all(dir).unwrap();
}
