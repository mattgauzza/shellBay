//! What is known of each agent account's plan limits, kept once for every chat in every project.
//! Any chat that hears new numbers changes them here, and all windows are told. A chat on a server has its own account, so it is not counted.
use crate::base::{home::write_whole, types::{Agent, Session}};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, path::Path, sync::mpsc::{self, Sender}, thread::JoinHandle};

const FILE: &str = "plans.json";
/// Hearing the same numbers again is told to the windows at most this often, for the time they show.
const AGAIN_MS: i64 = 60_000;

/// One limit, as Claude's status line gives it, with when it was heard, in milliseconds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Limit { pub used_percentage: f64, pub resets_at: Option<i64>, pub at: i64 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Plan { pub agent: Agent, pub account: Option<String>, pub at: i64, pub limits: BTreeMap<String, Limit> }

pub struct Plans { all: Vec<Plan>, save: Option<Sender<Vec<Plan>>>, saving: Option<JoinHandle<()>> }

impl Plans {
    /// Reads what was kept. The first time, it takes what each chat last heard.
    pub fn read(home: &Path, sessions: &[Session]) -> Self {
        let file = home.join(FILE);
        let kept = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Vec<Plan>>(&b).ok());
        let (save, to_save) = mpsc::channel::<Vec<Plan>>();
        // writing waits for the disk, which nothing else should
        let saving = std::thread::spawn(move || while let Ok(mut all) = to_save.recv() {
            while let Ok(newer) = to_save.try_recv() { all = newer }
            if let Ok(b) = serde_json::to_vec(&all) { let _ = write_whole(&file, b); }
        });
        let mut p = Self { all: kept.clone().unwrap_or_default(), save: Some(save), saving: Some(saving) };
        if kept.is_none() { for s in sessions { if let Some(v) = &s.limits { p.heard(s, v, s.moved_at.max(s.created_at)); } } }
        p
    }
    pub fn list(&self) -> &[Plan] { &self.all }

    /// Takes the limits a chat heard. An agent may say only some of them, so the others stay, and older numbers never replace newer ones. True when the windows should be told.
    pub fn heard(&mut self, s: &Session, v: &Value, at: i64) -> bool {
        if s.remote.is_some() || !s.agent.chats() { return false }
        let new: Vec<(String, Limit)> = v.as_object().into_iter().flatten().filter_map(|(k, l)| Some((k.clone(), Limit { used_percentage: l["used_percentage"].as_f64()?, resets_at: l["resets_at"].as_i64(), at }))).collect();
        if new.is_empty() { return false }
        let i = self.all.iter().position(|p| p.agent == s.agent && p.account == s.account).unwrap_or_else(|| {
            self.all.push(Plan { agent: s.agent, account: s.account.clone(), at: 0, limits: BTreeMap::new() });
            self.all.len() - 1
        });
        let (p, mut told) = (&mut self.all[i], false);
        for (k, l) in new {
            let was = p.limits.get(&k);
            if was.is_some_and(|w| w.at > l.at) { continue }
            told |= was.is_none_or(|w| w.used_percentage != l.used_percentage || w.resets_at != l.resets_at || l.at - w.at >= AGAIN_MS);
            // the time is kept as it was last told, so that hearing the same often still counts up to a minute
            if told { p.limits.insert(k, l); }
        }
        if told {
            p.at = p.at.max(at);
            if let Some(save) = &self.save { let _ = save.send(self.all.clone()); }
        }
        told
    }
}
impl Drop for Plans {
    fn drop(&mut self) { drop(self.save.take()); if let Some(t) = self.saving.take() { let _ = t.join(); } }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn chat(agent: Agent, account: Option<&str>) -> Session { Session { agent, account: account.map(Into::into), ..Default::default() } }
    fn used(p: &Plans, i: usize, k: &str) -> f64 { p.list()[i].limits[k].used_percentage }

    #[test]
    fn every_chat_shares_the_newest_numbers_of_its_account() {
        let home = std::env::temp_dir().join(format!("shellbay-plans-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        let (a, b, own, codex) = (chat(Agent::Claude, None), chat(Agent::Claude, None), chat(Agent::Claude, Some("personal")), chat(Agent::Codex, None));
        let old = Session { limits: Some(json!({ "five_hour": { "used_percentage": 3, "resets_at": 9 } })), moved_at: 500, ..a.clone() };
        let mut p = Plans::read(&home, &[old]);
        assert_eq!((used(&p, 0, "five_hour"), p.list()[0].at), (3.0, 500), "what chats knew before is taken once");
        assert!(p.heard(&a, &json!({ "five_hour": { "used_percentage": 20, "resets_at": 9 }, "seven_day": { "used_percentage": 80, "resets_at": 99 } }), 1000));
        assert!(p.heard(&b, &json!({ "five_hour": { "used_percentage": 25, "resets_at": 9 } }), 2000), "another chat changes the same record");
        assert_eq!((p.list().len(), used(&p, 0, "five_hour"), used(&p, 0, "seven_day")), (1, 25.0, 80.0), "a limit it did not say stays");
        assert!(!p.heard(&a, &json!({ "five_hour": { "used_percentage": 21, "resets_at": 9 } }), 1500), "older numbers do not replace newer ones");
        assert!(!p.heard(&a, &json!({ "five_hour": { "used_percentage": 25, "resets_at": 9 } }), 2500), "the same again soon is no news");
        assert!(p.heard(&a, &json!({ "five_hour": { "used_percentage": 25, "resets_at": 9 } }), 62_000), "but later the time is");
        assert!(p.heard(&own, &json!({ "five_hour": { "used_percentage": 1, "resets_at": null } }), 3000) && p.heard(&codex, &json!({ "seven_day": { "used_percentage": 2.5 } }), 3000));
        assert_eq!((p.list().len(), used(&p, 0, "five_hour")), (3, 25.0), "each account and agent has its own");
        assert!(!p.heard(&chat(Agent::Command, None), &json!({ "five_hour": { "used_percentage": 1 } }), 9000) && !p.heard(&a, &json!({}), 9000));
        let before = p.list().to_vec();
        drop(p);
        assert_eq!(Plans::read(&home, &[]).list(), before, "it is there again after a restart");
        let _ = std::fs::remove_dir_all(home);
    }
}
