pub mod activity;
pub mod asked;
pub mod chrome;
pub mod home;
pub mod logs;
pub mod project;
pub mod start;
pub mod text;
pub mod types;
pub mod win;
pub mod wire;

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// A pattern that is compiled once.
#[macro_export]
macro_rules! re {
    ($p:expr) => {{
        static R: std::sync::LazyLock<fancy_regex::Regex> = std::sync::LazyLock::new(|| fancy_regex::Regex::new($p).unwrap());
        &*R
    }};
}
