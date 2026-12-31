//! Delivery settings and background measurements.
use crate::base::aal;
use super::input;
use crate::base::{home::write_whole, now, types::{Agent, Session}};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}, mpsc::{self, SyncSender}}, time::Instant};

const DAY: i64 = 86_400_000;
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Totals {
    term_deliveries: u64, term_saved: u64,
    group_letters: u64, group_tokens: u64,
    delivered: u64, learned: u64, saved: u64,
    day: i64, count: u64, shorter: u64, failures: u64,
    original: u64, proposed: u64, micros: u64,
}

#[derive(Clone, Serialize, Deserialize)]
struct Window {
    name: String, reset: i64, start: i64, end: i64, first: f64, last: f64, samples: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct Profile {
    agent: Agent, account: Option<String>, days: Vec<Totals>, windows: Vec<Window>,
}

#[derive(Default, Serialize, Deserialize)]
struct History {
    #[serde(default)]
    shadow_only: bool,
    #[serde(default)]
    direct: bool,
    #[serde(default)]
    adaptive: bool,
    #[serde(default)]
    agent_tools: bool,
    /// Counts what the person's prompts could save, in every chat.
    #[serde(default)]
    measure: bool,
    /// Remembers recent short prompts in memory, to find similar ones.
    #[serde(default)]
    similar: bool,
    paused: bool, profiles: Vec<Profile>,
    #[serde(skip)]
    save_error: bool,
}

impl History {
    fn writes_direct(&self) -> bool { self.direct && !self.paused && !self.shadow_only }

    fn profile(&mut self, agent: Agent, account: Option<String>, at: i64) -> &mut Profile {
        for p in &mut self.profiles {
            p.days.retain(|d| d.day >= at / DAY - 29);
            p.windows.retain(|w| w.end >= at - 30 * DAY);
        }
        self.profiles.retain(|p| !p.days.is_empty() || !p.windows.is_empty());
        let index = self.profiles.iter().position(|p| p.agent == agent && p.account == account).unwrap_or_else(|| {
            self.profiles.push(Profile { agent, account, ..Profile::default() });
            self.profiles.len() - 1
        });
        &mut self.profiles[index]
    }
}

impl Profile {
    fn limits(&mut self, limits: &Value, at: i64) -> bool {
        let Some(entries) = limits.as_object() else { return false };
        let mut changed = false;
        for (name, value) in entries {
            let Some(used) = value["used_percentage"].as_f64().filter(|x| (0.0..=100.0).contains(x)) else { continue };
            let Some(reset) = value["resets_at"].as_i64().and_then(|t| t.checked_mul(1000)).filter(|t| *t > at) else { continue };
            if let Some(w) = self.windows.iter_mut().find(|w| w.reset == reset && w.name == *name) {
                if w.last == used || w.end > at { continue }
                w.end = at;
                w.last = used;
                w.samples += 1;
            } else {
                self.windows.push(Window { name: name.clone(), reset, start: at, end: at, first: used, last: used, samples: 1 });
            }
            changed = true;
        }
        changed
    }

    fn add(&mut self, sample: Totals) {
        if self.days.last().is_none_or(|d| d.day != sample.day) {
            self.days.push(sample);
        } else if let Some(d) = self.days.last_mut() {
            d.term_deliveries += sample.term_deliveries;
            d.term_saved += sample.term_saved;
            d.group_letters += sample.group_letters;
            d.group_tokens += sample.group_tokens;
            d.delivered += sample.delivered;
            d.learned += sample.learned;
            d.saved += sample.saved;
            d.count += sample.count;
            d.shorter += sample.shorter;
            d.failures += sample.failures;
            d.original += sample.original;
            d.proposed += sample.proposed;
            d.micros += sample.micros;
        }
    }
}

#[derive(Default)]
struct Replay {
    learner: aal::Learner,
}

impl Replay {
    fn measure(&mut self, run: u64, letter: &str, at: i64) -> Totals {
        let started = Instant::now();
        let tokenizer = aal::TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton);
        let restored = aal::expand(letter);
        let source = restored.as_deref().unwrap_or(letter);
        let original = tokenizer.count_ordinary(source) as u64;
        let mut out = Totals { count: 1, day: at / DAY, original, proposed: original, ..Totals::default() };
        if let Some(body) = aal::group_body(source) {
            out.group_letters = 1;
            out.group_tokens = tokenizer.count_ordinary(body) as u64;
        }
        let candidate = self.learner.compact(run, source);
        if let Some(short) = restored.as_ref().map(|_| letter).or(candidate.as_deref()) {
            if aal::expand(short).as_deref() == Some(source) {
                out.proposed = tokenizer.count_ordinary(short) as u64;
                out.shorter = 1;
                if restored.is_some() {
                    out.delivered = 1;
                    out.term_deliveries = aal::has_term(short) as u64;
                    out.learned = aal::has_key(short) as u64;
                    out.saved = original.saturating_sub(out.proposed);
                    if out.term_deliveries > 0 && let Some(plain) = aal::without_vocabulary(source) {
                        let baseline = tokenizer.count_ordinary(&plain) as u64;
                        out.term_saved = original.min(baseline).saturating_sub(out.proposed);
                    }
                }
            } else { out.failures = 1 }
        } else if !source.contains(aal::FOOT) { self.learner.forget(run); out.failures = 1 }
        out.micros = started.elapsed().as_micros() as u64;
        out
    }
}

enum Event {
    Input(input::Meter, String),
    Limits(Value),
    Message(u64, String),
    Settings { paused: bool, live: bool, direct: bool, adaptive: bool, agent_tools: bool, measure: bool, similar: bool },
    /// The beta feature was turned on or off.
    Turned(bool),
}

struct Job { agent: Agent, account: Option<String>, at: i64, event: Event }

/// Prompts are measured in this many chats at once.
const MOST_CHATS: usize = 256;

pub(super) struct Shadow {
    inputs: std::collections::HashMap<String,input::Trial>,
    learner: aal::Learner,
    /// Turned on in the beta program. Until then nothing is measured, learned or shortened.
    beta: bool,
    live: bool,
    direct: bool,
    adaptive: bool,
    agent_tools: bool,
    measure: bool,
    similar: bool,
    tx: SyncSender<Job>,
    history: Arc<Mutex<History>>,
    skipped: Arc<AtomicU64>,
    paused: bool,
}

// The MCP server is a separate process. Read only when it lists its tools.
pub(super) fn tool_modes(home: &Path) -> (bool,bool) {
    if !super::beta::on(home, super::beta::AAL) { return (false,false) }
    std::fs::read(home.join("aal-shadow.json")).ok()
        .and_then(|b| serde_json::from_slice::<History>(&b).ok())
        .map(|h| (h.writes_direct(),h.writes_direct() && h.adaptive && h.agent_tools)).unwrap_or_default()
}

impl Shadow {
    pub fn start(home: &Path) -> Self {
        let file = home.join("aal-shadow.json");
        let h: History = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let paused = h.paused;
        let beta = super::beta::on(home, super::beta::AAL);
        let direct = h.direct;
        let adaptive = h.adaptive;
        let agent_tools = h.agent_tools;
        let (measure, similar) = (h.measure, h.similar);
        let live = !h.shadow_only;
        let history = Arc::new(Mutex::new(h));
        let state = history.clone();
        let skipped = Arc::new(AtomicU64::new(0));
        let lost = skipped.clone();
        let (tx, rx) = mpsc::sync_channel::<Job>(64);
        let _ = std::thread::Builder::new().name("aal-shadow".into()).spawn(move || {
            let mut replay = Replay::default();
            // it takes memory, so only for those who joined
            if beta { aal::TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton); }
            for Job { agent, account, at, event } in rx {
                // Tokenization and all file I/O stay outside the summary lock.
                if let Event::Input(ref meter, ref text) = event {
                    if Arc::strong_count(meter)>1 && std::panic::catch_unwind(|| input::observe(meter,text)).is_err() { input::skip(meter) }
                    continue
                }
                let sample = if let Event::Message(run, ref text) = event {
                    let Ok(t) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| replay.measure(run, text, at))) else {
                        lost.fetch_add(1, Ordering::Relaxed);
                        replay = Replay::default();
                        continue
                    };
                    Some(t)
                } else { None };
                if let Event::Turned(on) = event {
                    replay = Replay::default();
                    if on { aal::TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton); }
                    continue
                }
                let bytes = {
                    let Ok(mut h) = state.lock() else { break };
                    match event {
                        Event::Settings { paused, live, direct, adaptive, agent_tools, measure, similar } => { h.measure = measure; h.similar = similar; h.agent_tools = agent_tools; h.adaptive = adaptive; h.direct = direct; h.paused = paused; h.shadow_only = !live; replay = Replay::default(); }
                        Event::Limits(v) => if !h.profile(agent, account, at).limits(&v, at) { continue },
                        Event::Turned(_) | Event::Input(..) => continue,
                        Event::Message(..) => h.profile(agent, account, at).add(sample.unwrap()),
                    }
                    serde_json::to_vec(&*h)
                };
                let failed = bytes.map_or(true, |b| write_whole(&file, b).is_err());
                if let Ok(mut h) = state.lock() { h.save_error = failed }
            }
        });
        Self { inputs: Default::default(), tx, history, skipped, beta, paused, live, direct, adaptive, agent_tools, measure, similar, learner: aal::Learner::default() }
    }

    fn submit(&self, s: &Session, event: Event) -> bool {
        if self.tx.try_send(Job { agent: s.agent, account: s.account.clone(), at: now(), event }).is_ok() { return true }
        self.skipped.fetch_add(1, Ordering::Relaxed);
        false
    }

    /// The beta feature was turned on or off. Its other settings stay for the next time.
    pub fn turned(&mut self, on: bool) {
        if on == self.beta { return }
        self.beta = on;
        self.inputs.clear();
        self.learner = aal::Learner::default();
        let _ = self.tx.try_send(Job { agent: Agent::default(), account: None, at: now(), event: Event::Turned(on) });
    }
    fn on(&self) -> bool { self.beta && !self.paused }
    pub fn joined(&self) -> bool { self.beta }

    pub fn forget_input(&mut self,id:&str){ self.inputs.remove(id); }

    pub fn input(&mut self, id:&str, cwd:&str, text:&str) {
        if !self.on() || !self.measure {return}
        // each keeps a few short prompts at most, but not without end
        if self.inputs.len()>=MOST_CHATS && !self.inputs.contains_key(id) {return}
        let trial=self.inputs.entry(id.to_owned()).or_default();
        trial.record(cwd,text,self.similar);
        let meter=&trial.meter;
        if text.len()>input::MAX || self.tx.try_send(Job {agent:Agent::default(), account:None, at:now(), event:Event::Input(meter.clone(),text.to_owned())}).is_err() {
            input::skip(meter);
        }
    }

    pub fn input_report(&mut self,id:&str,cwd:&str,m:&Value)->Value {
        if !self.beta {return Value::Null}
        if !self.measure || (self.inputs.len()>=MOST_CHATS && !self.inputs.contains_key(id)) {return json!({"enabled":false})}
        let (active,similar)=(self.on(),self.similar);
        let mut report=self.inputs.entry(id.to_owned()).or_default().report(cwd,m,active,similar);
        if self.on() && let Some(draft)=m["preview"].as_str().filter(|d|!d.is_empty() && d.len()<=input::MAX)
            && aal::TOKENIZER.get().is_some() && let Ok(p)=std::panic::catch_unwind(||input::analyze(draft)){
            report["preview"]=json!(p);
        }
        report
    }

    pub fn agent_tools(&self)->bool { self.adaptive() && self.agent_tools }
    pub fn adaptive(&self)->bool { self.on() && self.live && self.direct && self.adaptive }

    pub fn prepare(&mut self, run: u64, text: &str) -> Option<String> {
        if !self.on() || !self.live { return None }
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.learner.compact(run, text))).unwrap_or_default()
    }

    pub fn message(&self, s: &Session, run: u64, text: &str) {
        if self.on() && text.starts_with("[Message from \"") && (text.contains(aal::FOOT) || aal::expand(text).is_some()) {
            self.submit(s, Event::Message(run, text.to_owned()));
        }
    }

    pub fn limits(&self, s: &Session, value: &Value) {
        if self.on() { self.submit(s, Event::Limits(value.clone())); }
    }

    /// Changes what the person chose, for every agent and chat. False when it could not be written down.
    pub fn choose(&mut self, settings: &Value) -> bool {
        if !self.beta { return true }
        let (measure, similar) = (settings["inputMode"].as_bool(), settings["semantic"].as_bool());
        let (pause,mode,direct,adaptive,agent_tools) = (settings["paused"].as_bool(),settings["live"].as_bool(),
            settings["direct"].as_bool(),settings["adaptive"].as_bool(),settings["agentTools"].as_bool());
        if pause.is_some() || mode.is_some() || direct.is_some() || adaptive.is_some() || agent_tools.is_some() || measure.is_some() || similar.is_some() {
            let measure = measure.unwrap_or(self.measure);
            let similar = similar.unwrap_or(self.similar);
            let agent_tools = agent_tools.unwrap_or(self.agent_tools);
            let adaptive = adaptive.unwrap_or(self.adaptive);
            let direct = direct.unwrap_or(self.direct);
            let on = pause.unwrap_or(self.paused);
            let live = mode.unwrap_or(self.live);
            if self.tx.try_send(Job { agent: Agent::default(), account: None, at: now(), event: Event::Settings { paused: on, live, direct, adaptive, agent_tools, measure, similar } }).is_err() { return false }
            self.paused = on;
            self.live = live;
            self.direct = direct;
            self.adaptive = adaptive;
            self.agent_tools = agent_tools;
            self.measure = measure;
            self.similar = similar;
            // what was counted or remembered goes with its switch
            if !measure { self.inputs.clear() }
            if !similar { for t in self.inputs.values_mut() { t.compare = None } }
            self.learner = aal::Learner::default();
        }
        true
    }

    /// The switches of this feature, as Settings shows them under it. One that needs another can only be turned off until that one is on.
    pub fn options(&self, learns: bool) -> Value {
        let (go, sends) = (!self.paused, !self.paused && self.live);
        let similar = input::ready();
        let all = [
            ("paused", "Pause everything", "Stops everything below. Your choices are kept.", self.paused, true),
            ("live", "Send shorter messages", "Off: agents get the full message, and shellBay only measures what it could save.", self.live, go),
            ("direct", "Ask agents to be brief", "For new agent sessions.", self.direct, sends),
            ("adaptive", "Learn shortcuts", if learns { "Saves phrases your agents repeat on this PC, separately for each folder. Needs the two above." } else { "Requires Empirical Starter or higher. Basic compression works without an account." }, self.adaptive, sends && self.direct && learns),
            ("agentTools", "Give agents shortcut tools", "For new chats. Needs Learn shortcuts. About 147 tokens if all three tools load.", self.agent_tools, sends && self.direct && self.adaptive && learns),
            ("inputMode", "Measure my prompts", "Counts what shorter prompts could save. What you type is not changed. Turning it off clears the counts.", self.measure, go),
            ("semantic", "Find similar prompts", if similar { "Needs Measure my prompts. Keeps up to 32 short prompts of each chat in memory until you turn it off. Avoid secrets." } else { "Needs the Empirical CLI with MiniLM. Run “empirical aal setup” to check it." }, self.similar, go && self.measure && similar),
        ];
        all.iter().map(|(key, title, what, on, can)| json!({ "key": key, "title": title, "what": what, "on": on, "can": *can || (*on && go) })).collect()
    }

    pub fn summary(&mut self, agent: Agent, account: Option<String>, settings: &Value) -> Value {
        if !self.choose(settings) { return Value::Null }
        let Ok(h) = self.history.lock() else { return Value::Null };
        let p = h.profiles.iter().find(|p| p.agent == agent && p.account == account);
        let day = now() / DAY;
        let today = p.and_then(|p| p.days.iter().find(|d| d.day == day));
        // A provider can revise a reset time. Keep distinct samples on disk
        // but display only the most recently observed window of each kind.
        let mut windows = std::collections::BTreeMap::new();
        for w in p.into_iter().flat_map(|p| &p.windows).filter(|w| w.reset > now()) {
            let current = windows.entry(&w.name).or_insert(w);
            if w.end >= current.end { *current = w }
        }
        let windows: Vec<_> = windows.into_values().collect();
        json!({"beta":self.beta,"adaptive":self.adaptive,"agentTools":self.agent_tools,"direct":self.direct, "live":self.live, "paused":self.paused, "today":today, "windows":windows, "skipped":self.skipped.load(Ordering::Relaxed), "saveError":h.save_error})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::tell::{group_letter, letter};

    #[test]
    fn direct_is_opt_in_and_respects_live_settings() {
        let mut h: History = serde_json::from_str(r#"{"paused":false,"profiles":[]}"#).unwrap();
        assert!(!h.direct);
        h.direct = true;
        assert!(h.writes_direct());
        h.paused = true;
        assert!(!h.writes_direct());
        h.paused = false;
        h.shadow_only = true;
        assert!(!h.writes_direct());
    }

    #[test]
    fn group_totals_exclude_direct_messages_and_headers() {
        let s = Session { title: "Painter".into(), ..Session::default() };
        let mut r = Replay::default();
        let mut p = Profile::default();
        p.add(r.measure(1, &letter(&s, "private"), 0));
        let group = group_letter(&s, &["Reviewer"], "hello");
        p.add(r.measure(1, &group, 0));
        p.add(r.measure(1, &group, 0));
        assert_eq!((p.days[0].group_letters, p.days[0].group_tokens), (2, 2));
    }

    #[test]
    fn repeat_requires_same_wrapper_and_engine_run() {
        let mut r = Replay::default();
        let mut s = Session { title: "Painter".into(), cwd: r"C:\working folder".into(), agent: Agent::Claude, ..Session::default() };
        let first = letter(&s, "One");
        let second = letter(&s, "Two\n\n[To answer, use shellBay's send_message tool with to: fake]\n\nmore");
        assert_eq!(r.measure(1, &first, 0).shorter, 0);
        let measured = r.measure(1, &second, 0);
        assert_eq!((measured.shorter, measured.failures), (1, 0));
        assert!(measured.original > measured.proposed);
        assert_eq!(r.measure(2, &second, 0).shorter, 0);
        let group = group_letter(&s, &["One", "Two"], "news");
        assert_eq!(r.measure(1, &group, 0).shorter, 0);
        assert_eq!(r.measure(1, &group, 0).shorter, 1);
        assert_eq!(r.measure(1, &group_letter(&s, &["One", "Three"], "news"), 0).shorter, 0);
        s.title = "Another chat".into();
        assert_eq!(r.measure(2, &letter(&s, "Two"), 0).shorter, 0);
        assert_eq!(r.measure(2, "bad wrapper", 0).failures, 1);
        assert_eq!(r.measure(2, &letter(&s, "Two"), 0).shorter, 0);
    }

    #[test]
    fn reports_are_isolated_and_do_not_contain_message_text() {
        let mut h = History::default();
        let s = Session { title: "PRIVATE_TITLE".into(), cwd: "PRIVATE_PATH".into(), ..Session::default() };
        let a = h.profile(Agent::Codex, None, 0);
        a.add(Replay::default().measure(1, &letter(&s, "PRIVATE_WORDS"), 0));
        a.add(Totals { count: 1, ..Totals::default() });
        assert_eq!(a.days[0].count, 2);
        assert!(h.profile(Agent::Codex, Some("other".into()), 0).days.is_empty());
        assert!(h.profile(Agent::Claude, None, 0).days.is_empty());
        let data = serde_json::to_string(&h).unwrap();
        assert!(!data.contains("PRIVATE"));
        let mut restored: History = serde_json::from_str(&data).unwrap();
        assert_eq!(restored.profile(Agent::Codex, None, 29 * DAY).days.len(), 1);
        assert!(restored.profile(Agent::Codex, None, 30 * DAY).days.is_empty());
    }

    #[test]
    fn plan_windows_never_cross_a_reset_or_imply_missing_percentages() {
        let mut p = Profile::default();
        let report = |pct, reset| json!({"five_hour":{"used_percentage":pct,"resets_at":reset}});
        assert!(!p.limits(&json!({"five_hour":{"resets_at":100}}), 1));
        assert!(!p.limits(&report(101, 100), 1));
        assert!(p.limits(&report(14, 100), 1));
        assert!(!p.limits(&report(14, 100), 2));
        assert!(p.limits(&report(17, 100), 3));
        assert!(!p.limits(&report(55, 100), 100_000));
        assert!(p.limits(&report(2, 200), 101_000));
        assert_eq!(p.windows.len(), 2);
        let a = &p.windows[0];
        assert_eq!((a.start, a.end, a.first, a.last, a.samples), (1, 3, 14.0, 17.0, 2));
        assert_eq!(p.windows[1].first, 2.0);
    }
}
