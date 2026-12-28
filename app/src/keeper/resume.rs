//! Continues an agent by itself once its usage limit is over. Claude does this on its own, so it is only told whether to.
use super::{Keeper, Msg, status::Signal};
use crate::{base::{asked::files_under, home, now, types::{Agent, Status}}, re};
use serde_json::{Map, Value};
use std::{fs, io::{Read, Seek, SeekFrom}, path::Path, time::Duration};

pub const ASK: &str = "The usage limit is over. Continue where you stopped.";
/// The clocks may differ a little. In milliseconds.
pub(super) const MARGIN: i64 = 60_000;
/// How long it tries when the agent does not listen at first.
const TRIES: i64 = 10 * 60_000;
/// How often it continues before the person has to type something themselves.
pub(super) const IN_A_ROW: u8 = 3;
const FILE: &str = "resume.json";

/// Waiting for a limit to end. "asked" is when the request was put in the agent's box.
pub struct Wait { at: i64, asked: Option<i64> }

/// Which agents continue by themselves. One that was never set is missing, and does.
pub fn choices(home: &Path) -> Map<String, Value> { fs::read(home.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default() }
pub fn choose(home: &Path, agent: &str, on: bool) -> Result<(), String> {
    if !["claude", "codex", "copilot"].contains(&agent) { return Err("That agent cannot continue by itself".into()) }
    let mut all = choices(home);
    all.insert(agent.into(), on.into());
    let (file, new) = (home.join(FILE), home.join(format!("{FILE}.new")));
    fs::write(&new, Value::Object(all).to_string()).and_then(|_| fs::rename(new, file)).map_err(|e| e.to_string())
}

/// How long Copilot says to wait, in milliseconds. A monthly quota has no such time.
fn copilot_wait(error: &str) -> Option<i64> {
    if !re!(r"(?i)rate limit").is_match(error).unwrap_or(false) { return None }
    let m = re!(r"(?i)\bin (?:(\d{1,3}) hours?)?(?:,? ?(?:and )?)?(?:(\d{1,3}) minutes?)?").captures_iter(error).flatten().find(|m| m.get(1).or(m.get(2)).is_some())?;
    let n = |i: usize| m.get(i).and_then(|g| g.as_str().parse::<i64>().ok()).unwrap_or(0);
    Some((n(1) * 60 + n(2)) * 60_000).filter(|t| *t > 0)
}
/// When every limit that is used up has ended, from the last time Codex wrote them down.
fn codex_resets(log: &str) -> Option<i64> {
    let last = log.lines().rev().filter(|l| l.contains("\"rate_limits\"")).find_map(|l| serde_json::from_str::<Value>(l).ok().map(|m| m["payload"]["rate_limits"].clone()).filter(Value::is_object))?;
    [&last["primary"], &last["secondary"]].into_iter().filter(|l| l["used_percent"].as_f64().is_some_and(|n| n >= 100.0)).filter_map(|l| l["resets_at"].as_i64()).max().map(|t| t * 1000)
}
fn codex_log(chat: &str) -> Option<String> {
    let mut found = vec![];
    files_under(&home::homes().codex.join("sessions"), &|n| n.ends_with(&format!("{chat}.jsonl")), &mut found);
    let mut f = fs::File::open(found.first()?).ok()?;
    let size = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(size.saturating_sub(1 << 20))).ok()?;
    let mut b = vec![];
    f.read_to_end(&mut b).ok()?;
    Some(String::from_utf8_lossy(&b).into_owned())
}
/// Pressing one of these would answer a question instead of sending the request.
fn asks(screen: &str) -> bool { re!(r"(?i)\b(enter|esc)\b.{0,12}\b(confirm|select|cancel|back|submit)\b").is_match(screen).unwrap_or(true) }
/// What the terminal itself sends, such as that it has the focus, is not typing.
pub fn types(data: &str) -> bool { !data.starts_with("\x1b[") && !data.starts_with("\x1bO") && !data.starts_with("\x1b]") && !data.starts_with("\x1bP") || data.starts_with("\x1b[200~") }

impl Keeper {
    /// Hears what an agent reports, to know when a limit stopped it and when it goes on.
    pub(super) fn limited(&mut self, id: &str, x: &Signal) {
        let Some(s) = self.session(id).filter(|s| s.remote.is_none()) else { return };
        let (agent, chat) = (s.agent, s.chat_id.clone());
        match x {
            Signal::TurnStart { .. } | Signal::Tool { .. } => self.wait(id, None),
            Signal::Error(t) if agent == Agent::Copilot => if let Some(ms) = copilot_wait(t) { self.wait(id, Some(now() + ms)) },
            Signal::TurnEnd { .. } | Signal::Interrupt if agent == Agent::Codex => {
                let Some(l) = self.live.get_mut(id) else { return };
                if !re!(r"(?i)hit your usage limit").is_match(&l.screen.visible()).unwrap_or(false) { return }
                let (Some(chat), me, id) = (chat, self.me.clone(), id.to_owned()) else { return };
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(1)); // its log is written just after
                    if let Some(at) = codex_log(&chat).and_then(|l| codex_resets(&l)).filter(|t| *t > now()) { let _ = me.send(Msg::Limit(id, at)); }
                });
            }
            _ => {}
        }
    }
    /// Sets when a session goes on by itself, or that it does not.
    pub(super) fn wait(&mut self, id: &str, at: Option<i64>) {
        let Some(agent) = self.session(id).map(|s| s.agent) else { return };
        let on = choices(&self.home).get(agent.name()) != Some(&Value::Bool(false));
        let later = |t: i64| if let Some(ms) = std::env::var("SHELLBAY_LIMIT_ENDS").ok().and_then(|t| t.parse::<i64>().ok()) { now() + ms /* for tests */ } else { t + MARGIN };
        // a chat run as an engine is asked as any message is, once its time comes
        if let Some(l) = self.engines.get_mut(id) {
            let at = at.filter(|_| on && l.resumed < IN_A_ROW).map(later);
            if at.is_none() && l.wait.is_none() { return }
            l.wait = at;
            return self.change(id, true, |s| s.resumes_at = at);
        }
        let Some(l) = self.live.get_mut(id) else { return };
        let at = at.filter(|_| on && l.resumed < IN_A_ROW).map(later);
        if at.is_none() && l.wait.is_none() { return }
        l.wait = at.map(|at| Wait { at, asked: None });
        self.change(id, true, |s| s.resumes_at = at);
    }
    /// Asks an agent to go on when its time has come. The request is only sent once it is seen in the agent's box.
    pub(super) fn go_on(&mut self, id: &str, at: i64) {
        let Some(l) = self.live.get_mut(id) else { return };
        let Some(w) = l.wait.as_mut().filter(|w| at >= w.at) else { return };
        let screen = l.screen.visible();
        let free = l.state.prompt.is_none() && matches!(l.state.status, Status::NeedsYou | Status::Done | Status::Idle) && !asks(&screen);
        match w.asked {
            None if free => { w.asked = Some(at); l.pty.write(&format!("\x1b[200~{ASK}\x1b[201~")) }
            Some(_) if free && screen.contains("Continue where you stopped") => { l.resumed += 1; l.pty.write("\r"); self.waking.remove(id); self.wait(id, None) }
            Some(t) if at - t > 5000 => self.wait(id, None),
            None if at - w.at > TRIES => self.wait(id, None),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn copilot_says_how_long() {
        assert_eq!(copilot_wait("You've hit your rate limit. Please wait for your limit to reset in 1 hour 40 minutes or switch to auto model to continue."), Some(100 * 60_000));
        assert_eq!(copilot_wait("Sorry, you've hit a rate limit that restricts the number of requests you can make within a specific time period. Please try again in 2 hours. Please review"), Some(120 * 60_000));
        assert_eq!(copilot_wait("you've hit a rate limit. Please try again in 30 minutes."), Some(30 * 60_000));
        assert_eq!(copilot_wait("You have exceeded your monthly quota"), None);
        assert_eq!(copilot_wait("rate limit in general"), None);
    }
    #[test]
    fn codex_waits_for_the_limits_that_are_used_up() {
        let line = |a: f64, b: f64| format!(r#"{{"payload":{{"type":"token_count","rate_limits":{{"primary":{{"used_percent":{a},"resets_at":100}},"secondary":{{"used_percent":{b},"resets_at":900}}}}}}}}"#);
        assert_eq!(codex_resets(&line(100.0, 40.0)), Some(100_000));
        assert_eq!(codex_resets(&line(100.0, 100.0)), Some(900_000));
        assert_eq!(codex_resets(&format!("{}\n{}", line(100.0, 100.0), line(3.0, 40.0))), None);
    }
    #[test]
    fn only_the_person_types() {
        assert!(types("a") && types("\x1b") && types("\r") && types("\x1b[200~text\x1b[201~"));
        assert!(!types("\x1b[I") && !types("\x1b[?1;2c") && !types("\x1b[<0;5;5M"));
    }
}
