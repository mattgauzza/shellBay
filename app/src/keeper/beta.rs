//! The beta program: features that are tried out before they are finished. Each is off until the person turns it on in Settings.
//! To add one, give it a line in FEATURES, and ask on(home, key) where it runs. Settings lists what is here.
use crate::base::home::write_whole;
use serde_json::{Value, json};
use std::path::Path;

pub const AAL: &str = "aal";
/// Each feature's key, its name, and what it does, as Settings says it. A key stays the same for as long as the feature is here.
const FEATURES: [(&str, &str, &str); 1] = [
    (AAL, "Adaptive Agent Language", "Sends messages between your agents in a shorter form when the original can be rebuilt exactly. What you write is never changed. For all your agents and chats. Its counts are in a chat's Usage tab."),
];
/// Where the features turned on are written, one key a line.
const FILE: &str = "beta";

fn written(home: &Path) -> Vec<String> { std::fs::read_to_string(home.join(FILE)).unwrap_or_default().lines().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).collect() }
/// Whether the person turned this feature on. One that is no longer offered is off.
pub fn on(home: &Path, key: &str) -> bool { FEATURES.iter().any(|f| f.0 == key) && written(home).iter().any(|k| k == key) }
/// Turns a feature on or off. Keys this version doesn't know stay, as another version may.
pub fn set(home: &Path, key: &str, on: bool) -> Result<(), String> {
    if !FEATURES.iter().any(|f| f.0 == key) { return Err("There is no such beta feature".into()) }
    let mut all = written(home);
    all.retain(|k| k != key);
    if on { all.push(key.into()) }
    write_whole(&home.join(FILE), all.join("\n").as_bytes()).map_err(|e| e.to_string())
}
/// Every feature, for Settings.
pub fn list(home: &Path) -> Value { FEATURES.iter().map(|(key, title, what)| json!({ "key": key, "title": title, "what": what, "on": on(home, key) })).collect() }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn features_are_off_until_turned_on() {
        let home = std::env::temp_dir().join(format!("shellbay-beta-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        for (key, ..) in FEATURES { assert!(!on(&home, key), "{key}") }
        std::fs::write(home.join(FILE), "from-a-newer-version\n").unwrap();
        set(&home, AAL, true).unwrap();
        set(&home, AAL, true).unwrap();
        assert!(on(&home, AAL));
        assert_eq!(written(&home), ["from-a-newer-version", AAL]);
        assert!(!on(&home, "from-a-newer-version"), "one this version doesn't have is off");
        assert_eq!(list(&home)[0]["on"], true);
        set(&home, AAL, false).unwrap();
        assert!(!on(&home, AAL));
        assert!(set(&home, "nothing", true).is_err());
        std::fs::remove_dir_all(&home).unwrap();
    }
}
