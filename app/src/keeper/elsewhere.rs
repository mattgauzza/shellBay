use crate::base::{home::homes, logs::log_of, types::Agent, win};
use serde_json::Value;

pub struct Other { pub pid: u32, pub began: u64, pub chat: String, pub busy: bool }

/// The other account a chat belongs to.
pub fn account_of(chat: &str) -> Option<String> { let at = homes(); Some(at.account(&log_of(Agent::Claude, chat, &at)?)?.1) }

/// Ends the Claude that has this chat open, unless it is busy, and waits for it to be gone.
pub fn let_go(chat: &str) { for c in claudes() { if c.chat == chat && !c.busy { win::end(c.pid, c.began); } } }

/// The Claudes running on this PC, from the list Claude keeps of its sessions.
pub fn claudes() -> Vec<Other> {
    homes().claudes().flat_map(|c| std::fs::read_dir(c.join("sessions")).into_iter().flatten().flatten()).filter_map(|f| {
        let m: Value = serde_json::from_str(&std::fs::read_to_string(f.path()).ok()?).ok()?;
        let (pid, noted) = (u32::try_from(m["pid"].as_u64()?).ok().filter(|p| *p > 0)?, &m["procStart"]);
        // a leftover file can name a process number that something else uses now
        let (began, noted) = (win::started(pid)?, noted.as_u64().or_else(|| noted.as_str()?.parse().ok())?);
        (began.abs_diff(noted) <= 50_000_000).then(|| Other { pid, began, chat: m["sessionId"].as_str().unwrap_or("").into(), busy: m["status"] != "idle" })
    }).collect()
}
