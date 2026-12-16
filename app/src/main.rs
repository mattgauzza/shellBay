#![cfg_attr(not(test), windows_subsystem = "windows")]
mod base;
mod keeper;
mod window;

/// One program with two parts. The keeper owns the terminals and outlives the windows.
fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--start-keeper") => base::start::starter(),
        Some("--keeper") => keeper::run(),
        _ => window::run(),
    }
}
