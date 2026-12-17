//! Keeps an installed copy current from the project's releases. An update is downloaded in the background and put in place when the person says so.
//! Sessions go on meanwhile, because the keeper runs from a copy of its own.
use super::Shell;
use crate::base::start::installed;
use serde_json::json;
use std::{sync::{Arc, Mutex}, time::Duration};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::time::sleep;

const FIRST: Duration = Duration::from_secs(10);
const LAST: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(10 * 60);

#[derive(Default)]
pub struct Waiting(Mutex<Option<(Update, Vec<u8>)>>, /** One look at a time. */ tokio::sync::Mutex<()>);
impl Waiting { pub fn version(&self) -> Option<String> { self.0.lock().unwrap().as_ref().map(|u| u.0.version.clone()) } }

/// Looks for a newer version and downloads it. Each release is signed, and one with another signature is refused. Gives the version that is ready, if there is one.
pub async fn look(s: &Shell) -> Result<Option<String>, String> {
    if !installed() { return Err("Only an installed copy updates itself".into()) }
    let _one = s.update.1.lock().await;
    let newer = s.app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    if let Some(u) = newer && s.update.version().as_deref() != Some(&u.version) {
        let (file, version) = (u.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?, u.version.clone());
        *s.update.0.lock().unwrap() = Some((u, file));
        s.windows.all(&json!({ "t": "update", "version": version }));
    }
    Ok(s.update.version())
}
/// Looks soon after the start and every few minutes.
pub async fn watch(s: Arc<Shell>) {
    if !installed() { return }
    sleep(FIRST).await;
    loop {
        // offline, or GitHub cannot be reached: the next look tries again
        let _ = look(&s).await;
        sleep(EVERY).await;
    }
}

/// Looks once more before it installs, because a newer one may have come out since. When that takes long, the one that is here goes in.
pub async fn latest(s: Arc<Shell>) {
    let _ = tokio::time::timeout(LAST, look(&s)).await;
    let _ = tokio::task::spawn_blocking(move || install(&s)).await;
}
/// Starts the installer and ends this process. The installer opens the new version.
fn install(s: &Shell) {
    let Some((u, file)) = s.update.0.lock().unwrap().take() else { return };
    if let Err(e) = u.install(&file) {
        let version = u.version.clone();
        *s.update.0.lock().unwrap() = Some((u, file));
        s.windows.all(&json!({ "t": "update", "version": version, "failed": e.to_string() }));
    }
}
