//! Keeps an installed copy current from the project's releases. An update is downloaded in the background and put in place when the person says so.
//! Sessions go on meanwhile, because the keeper runs from a copy of its own.
use super::Shell;
use crate::base::start::installed;
use serde_json::json;
use std::{sync::{Arc, Mutex}, time::Duration};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::time::sleep;

const FIRST: Duration = Duration::from_secs(10);
const EVERY: Duration = Duration::from_secs(30 * 60);

#[derive(Default)]
pub struct Waiting(Mutex<Option<(Update, Vec<u8>)>>);
impl Waiting { pub fn version(&self) -> Option<String> { self.0.lock().unwrap().as_ref().map(|u| u.0.version.clone()) } }

/// Looks now and every half hour. Each release is signed, and one with another signature is refused.
pub async fn watch(s: Arc<Shell>) {
    if !installed() { return }
    sleep(FIRST).await;
    loop {
        // offline, or GitHub cannot be reached: the next look tries again
        if let Ok(u) = s.app.updater() && let Ok(Some(u)) = u.check().await && s.update.version().as_deref() != Some(&u.version) && let Ok(file) = u.download(|_, _| {}, || {}).await {
            let version = u.version.clone();
            *s.update.0.lock().unwrap() = Some((u, file));
            s.windows.all(&json!({ "t": "update", "version": version }));
        }
        sleep(EVERY).await;
    }
}

/// Starts the installer and ends this process. The installer opens the new version.
pub fn install(s: &Shell) {
    let Some((u, file)) = s.update.0.lock().unwrap().take() else { return };
    if let Err(e) = u.install(&file) {
        let version = u.version.clone();
        *s.update.0.lock().unwrap() = Some((u, file));
        s.windows.all(&json!({ "t": "update", "version": version, "failed": e.to_string() }));
    }
}
