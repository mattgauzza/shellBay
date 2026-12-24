//! Matt's own Chrome: where it is installed and which profiles it has, read from Chrome's own list, so nothing needs setting up.
use serde::Serialize;
use std::path::{Path, PathBuf};

/// shellBay's extension, fixed by the key in extension/manifest.json.
pub const EXTENSION_ID: &str = "bnpmhpeologegdahiiooejcdfbfffcon";

/// One of Chrome's profiles, as its own profile menu shows it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Profile { pub dir: String, pub name: String, pub email: String, pub picture: Option<PathBuf> }

/// Where Chrome is installed. SHELLBAY_CHROME stands in for it in tests.
pub fn chrome_exe() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("SHELLBAY_CHROME") { return Some(PathBuf::from(p)) }
    use winreg::{RegKey, enums::*};
    let from_registry = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().find_map(|root| {
        let k = RegKey::predef(root).open_subkey(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe").ok()?;
        Some(PathBuf::from(k.get_value::<String, _>("").ok()?))
    });
    from_registry.filter(|p| p.is_file()).or_else(|| {
        ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(std::env::var_os).map(|d| PathBuf::from(d).join(r"Google\Chrome\Application\chrome.exe")).find(|p| p.is_file())
    })
}

/// Chrome's own list of profiles. SHELLBAY_CHROME_STATE stands in for it in tests, so they never read Matt's.
fn local_state() -> PathBuf {
    std::env::var_os("SHELLBAY_CHROME_STATE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join(r"Google\Chrome\User Data\Local State"))
}

/// Chrome's profiles, the one used last first.
pub fn profiles() -> Vec<Profile> {
    let at = local_state();
    let Ok(text) = std::fs::read_to_string(&at) else { return vec![] };
    parse_profiles(&text, at.parent().unwrap_or(Path::new("")))
}

/// The profiles in a Local State file. user_data is the folder that holds each profile's own folder.
pub fn parse_profiles(local_state: &str, user_data: &Path) -> Vec<Profile> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(local_state) else { return vec![] };
    let last = v["profile"]["last_used"].as_str().unwrap_or("Default");
    let mut all: Vec<Profile> = v["profile"]["info_cache"].as_object().into_iter().flatten().map(|(dir, p)| {
        let picture = user_data.join(dir).join("Google Profile Picture.png");
        Profile { dir: dir.clone(), name: p["name"].as_str().unwrap_or(dir).to_owned(), email: p["user_name"].as_str().unwrap_or("").to_owned(), picture: picture.is_file().then_some(picture) }
    }).collect();
    all.sort_by(|a, b| (a.dir != last).cmp(&(b.dir != last)).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_come_from_local_state_last_used_first() {
        let state = r#"{"profile":{"last_used":"Profile 2","info_cache":{"Default":{"name":"Person 3","user_name":"a@b.c"},"Profile 2":{"name":"Kara","user_name":""}}}}"#;
        let p = parse_profiles(state, Path::new("C:/nowhere"));
        assert_eq!(p.iter().map(|p| p.dir.as_str()).collect::<Vec<_>>(), ["Profile 2", "Default"]);
        assert_eq!(p[1].email, "a@b.c");
        assert_eq!(p[1].name, "Person 3");
        assert_eq!(p[0].picture, None, "no picture file there");
    }

    #[test]
    fn a_broken_local_state_gives_no_profiles() {
        assert!(parse_profiles("{", Path::new("C:/nowhere")).is_empty());
    }
}
