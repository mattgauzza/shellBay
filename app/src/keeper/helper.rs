//! Keeps the history process running. It is apart from the keeper, so nothing that goes wrong in it can end a session.
use super::{Msg, log};
use crate::{base::{home::NO_WINDOW, start::newest_copy}, history::AGAIN};
use std::{io::Read, os::windows::process::CommandExt, path::PathBuf, process::{Command, Stdio}, sync::mpsc::Sender, thread, time::{Duration, Instant}};

const QUICK: Duration = Duration::from_secs(60);
const MOST: u32 = 3;

/// It sees the keeper's connection close and ends by itself, after finishing what it was writing.
pub fn start(home: PathBuf, me: Sender<Msg>) {
    thread::spawn(move || {
        let mut quick = 0;
        loop {
            let (began, mut why) = (Instant::now(), String::new());
            let code = (|| {
                let exe = match newest_copy(&home) { Some(e) => e, None => std::env::current_exe()? };
                let mut c = Command::new(exe).arg("--history").env("SHELLBAY_HOME", &home).current_dir(&home).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).creation_flags(NO_WINDOW).spawn()?;
                if let Some(e) = &mut c.stderr { let _ = e.take(4000).read_to_string(&mut why); }
                c.wait().map(|s| s.code())
            })().unwrap_or_else(|e| { why = e.to_string(); None });
            if code == Some(AGAIN) { continue }
            quick = if began.elapsed() < QUICK { quick + 1 } else { 1 };
            let why = why.trim().to_owned();
            log(&home, &format!("the history ended ({code:?}): {why}"));
            // the keeper left, so nothing is listening
            if quick >= MOST { let _ = me.send(Msg::NoHistory(why)); return }
            thread::sleep(Duration::from_millis(500) * quick);
        }
    });
}
