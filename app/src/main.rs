#![cfg_attr(not(test), windows_subsystem = "windows")]
mod base;
mod browser;
mod history;
mod keeper;
mod window;

/// One program with three parts. The keeper owns the terminals and outlives the windows. The history reads and searches past sessions.
fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--start-keeper") => base::start::starter(),
        Some("--keeper") => keeper::run(),
        Some("--line") => keeper::line::run(),
        Some("--tools") => keeper::tools::run(),
        Some("--history") => history::run(),
        Some("--add-to-explorer") => window::explorer::add(),
        Some("--what-it-prints") => window::says::run(),
        Some("--scheduled") => window::schedule::run(),
        Some("--drop-schedule") => window::schedule::drop_all(),
        Some("--browser-off") => { let _ = window::browser_setup::set(&base::home::home(), false); }
        Some("--quit") => base::start::quit(),
        // Chrome starts its helper with the extension that asked for it
        Some(a) if a.starts_with("chrome-extension://") => { browser::host::find_home(); browser::host::run() }
        Some("--browser-host-test") => { browser::host::find_home(); browser::host::run_pretend() }
        _ => window::run(),
    }
}
