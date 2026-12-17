//! What the page of a project shows besides its sessions: its branch and last commits, its scripts, and the person's own note.
use super::files;
use crate::{base::{home::write_whole, project::project_of}, re};
use serde::Serialize;
use serde_json::{Map, Value};
use std::{fs, io, path::Path, sync::Mutex};

const SCRIPTS: usize = 24;
const LONGEST_NOTE: usize = 20_000;

#[derive(Serialize)]
pub struct Script { name: String, command: String, /** What it runs. */ what: String }
#[derive(Serialize)]
pub struct About { folder: String, root: String, name: String, git: Option<files::Standing>, scripts: Vec<Script>, note: String }

pub fn about(folder: &Path, home: &Path) -> About {
    let (name, root) = project_of(folder);
    let note = notes(home).get(&root.to_lowercase()).and_then(Value::as_str).unwrap_or("").into();
    About { git: files::standing(folder), scripts: scripts(folder), folder: folder.display().to_string(), root, name, note }
}

/// The scripts in package.json, run with the program the folder uses.
fn scripts(folder: &Path) -> Vec<Script> {
    let Some(all) = fs::read_to_string(folder.join("package.json")).ok().filter(|t| t.len() < 1 << 20).and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok()) else { return vec![] };
    let with = [("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lock", "bun"), ("bun.lockb", "bun")].iter().find(|(f, _)| folder.join(f).exists()).map_or("npm", |x| x.1);
    let Some(all) = all["scripts"].as_object() else { return vec![] };
    // the name becomes part of a command, so only plain ones. What runs before or after another one is not for people
    let plain = |n: &str| re!(r"^[A-Za-z0-9][\w:.@/-]*$").is_match(n).unwrap_or(false);
    let beside = |n: &str| ["pre", "post"].iter().any(|p| n.strip_prefix(p).is_some_and(|of| all.contains_key(of)));
    all.iter().filter(|(n, _)| plain(n) && !beside(n)).take(SCRIPTS).map(|(n, w)| Script { name: n.clone(), command: format!("{with} run {n}"), what: w.as_str().unwrap_or("").chars().take(300).collect() }).collect()
}

/// One at a time, so that two windows never lose each other's.
static WRITING: Mutex<()> = Mutex::new(());
fn notes(home: &Path) -> Map<String, Value> { fs::read_to_string(home.join("notes.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default() }
pub fn note(home: &Path, root: &str, text: &str) -> io::Result<()> {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let file = home.join("notes.json");
    // one that cannot be read is put aside and not written over
    if fs::read_to_string(&file).is_ok_and(|t| serde_json::from_str::<Map<String, Value>>(&t).is_err()) { fs::rename(&file, home.join("notes.damaged.json"))? }
    let mut all = notes(home);
    if text.trim().is_empty() { all.remove(&root.to_lowercase()); } else { all.insert(root.to_lowercase(), text.chars().take(LONGEST_NOTE).collect::<String>().into()); }
    write_whole(&file, serde_json::to_string_pretty(&all)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_project_tells_its_scripts_and_keeps_its_note() {
        let dir = std::env::temp_dir().join(format!("shellbay-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("package.json"), r#"{"scripts":{"dev":"vite","predev":"x","test:app":"node t","bad & calc":"y"}}"#).unwrap();
        let commands = |d: &Path| about(d, d).scripts.into_iter().map(|s| s.command).collect::<Vec<_>>();
        assert_eq!(commands(&dir), ["npm run dev", "npm run test:app"]);
        fs::write(dir.join("pnpm-lock.yaml"), "").unwrap();
        assert_eq!(commands(&dir)[0], "pnpm run dev");
        let root = about(&dir, &dir).root;
        note(&dir, &root.to_uppercase(), "ask about the logo").unwrap();
        assert_eq!(about(&dir, &dir).note, "ask about the logo");
        note(&dir, &root, " ").unwrap();
        assert_eq!(about(&dir, &dir).note, "");
        fs::write(dir.join("notes.json"), "{ half").unwrap();
        note(&dir, &root, "new").unwrap();
        assert_eq!(fs::read_to_string(dir.join("notes.damaged.json")).unwrap(), "{ half");
        let _ = fs::remove_dir_all(&dir);
    }
}
