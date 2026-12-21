//! Claude's status line, which shellBay runs to learn its plan's limits. It prints nothing, so Claude's screen stays as it was.
use serde_json::{Value, json};
use std::io::{Read, Write};

/// What is sent on: the limits, and which chat they belong to. Nothing when Claude gave none.
pub fn body(given: &str) -> Option<Value> {
    let m: Value = serde_json::from_str(given).ok()?;
    let limits = m["rate_limits"].as_object().filter(|l| !l.is_empty())?;
    Some(json!({ "hook_event_name": "StatusLine", "session_id": m["session_id"], "rate_limits": limits }))
}

/// Run as "shellbay --line <url> <key>". Claude waits for it, so it gives up quickly.
pub fn run() {
    let (url, key) = (std::env::args().nth(2).unwrap_or_default(), std::env::args().nth(3).unwrap_or_default());
    let mut given = String::new();
    let _ = std::io::stdin().take(1 << 20).read_to_string(&mut given);
    let Some(b) = body(&given) else { return };
    let Some(rest) = url.strip_prefix("http://") else { return };
    let (host, path) = rest.split_once('/').map_or((rest, String::new()), |(h, p)| (h, format!("/{p}")));
    let Ok(addr) = host.parse::<std::net::SocketAddr>() else { return };
    let Ok(mut s) = std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(500)) else { return };
    let _ = s.set_write_timeout(Some(std::time::Duration::from_millis(500)));
    let b = b.to_string();
    let _ = write!(s, "POST {path} HTTP/1.1\r\nHost: {host}\r\nx-shellbay: {key}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{b}", b.len());
    let _ = s.set_read_timeout(Some(std::time::Duration::from_millis(500)));
    let _ = s.read(&mut [0; 64]);
}

#[test]
fn only_the_limits_go_on() {
    let given = r#"{"session_id":"abc","model":{"id":"claude-haiku-5-5"},"rate_limits":{"five_hour":{"used_percentage":18,"resets_at":1797874200},"seven_day":{"used_percentage":72,"resets_at":1798020000}}}"#;
    assert_eq!(body(given), Some(json!({ "hook_event_name": "StatusLine", "session_id": "abc", "rate_limits": { "five_hour": { "used_percentage": 18, "resets_at": 1797874200 }, "seven_day": { "used_percentage": 72, "resets_at": 1798020000 } } })));
    assert_eq!(body(r#"{"session_id":"abc"}"#), None, "an API key has no plan limits");
    assert_eq!(body("not json"), None);
}
