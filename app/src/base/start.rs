use super::{home::home, wire::{self, Fault, Heard, Peer}, win};
use std::{env, fs, os::windows::process::CommandExt, path::Path, process::{Command, Stdio}, time::{Duration, Instant}};

const DETACHED: u32 = 0x0000_0008 | 0x0000_0200;

/// Starts the keeper and leaves. Windows can then end the window "and its children" without reaching the keeper.
pub fn starter() {
    let Ok(me) = env::current_exe() else { return };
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
