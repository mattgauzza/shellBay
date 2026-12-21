use crate::{base::types::{Agent, Status}, re};

#[derive(Clone, Debug, PartialEq)]
pub enum Signal {
    /// "key" identifies the tool call it is about, when the agent says.
    /// "Change" is the file and what it would change in it, when it asks to edit one.
    Prompt { text: String, key: Option<String>, change: Option<serde_json::Value> },
    PromptGone,
    Tool { key: Option<String> },
    TurnStart { text: String },
    /// "background" is how much work the agent left running. No text means the agent did not say what it wrote.
    TurnEnd { text: Option<String>, background: usize },
    Interrupt,
    Error(String),
    Chat(String),
    /// The plan's limits, as Claude's status line gives them.
    Limits(serde_json::Value),
    Output,
    Seen,
    Tick,
}

#[derive(Clone, Debug)]
pub struct Prompt { pub at: i64, pub text: String, pub key: Option<String>, pub change: Option<serde_json::Value> }
#[derive(Clone, Debug)]
pub struct State { pub status: Status, pub note: String, /** The note is an error. */ pub failed: bool, pub chat: Option<String>, pub weak: bool, pub prompt: Option<Prompt>, pub output_at: i64, pub tick_at: i64 }

const PROMPT_MS: i64 = 1000;
const QUIET_MS: i64 = 5 * 60_000;
const QUIET_WEAK_MS: i64 = 60_000;
const ASLEEP_MS: i64 = 10_000;

pub fn first(agent: Agent) -> Status { if agent == Agent::Command { Status::Running } else { Status::Idle } }

/// The question an agent's message ends with, or nothing. A list of choices after it is allowed.
pub fn question(text: &str) -> String {
    let text = re!(r"```[\s\S]*?(```|$)").replace_all(text, "");
    let mut blocks: Vec<&str> = re!(r"\n\s*\n").split(text.trim()).flatten().collect();
    while blocks.len() > 1 && blocks.last().unwrap().split('\n').all(|l| re!(r"^\s*([-*•]|\d+[.)])\s").is_match(l).unwrap_or(false)) { blocks.pop(); }
    // bold and code marks are not part of what is asked
    let last = re!(r"\*\*|__|`").replace_all(blocks.last().unwrap_or(&""), "");
    let last = re!(r"\s+").replace_all(&last, " ").into_owned();
    let asked = re!(r#"[^.!?]*(?:[.!](?!\s)[^.!?]*)*\?(?=[\s"')\]*_]|$)"#).find_iter(&last).flatten().last().map_or("", |m| m.as_str());
    asked.trim_start_matches(|c: char| c.is_whitespace() || "*_\"')]".contains(c)).trim().to_owned()
}

impl State {
    pub fn new(agent: Agent, at: i64) -> Self { State { status: first(agent), note: String::new(), failed: false, chat: None, weak: false, prompt: None, output_at: at, tick_at: at } }

    fn to(&mut self, at: i64, status: Status, note: String) { self.status = status; self.note = note; self.failed = false; self.prompt = None; self.output_at = at }

    /// The whole of shellBay's status rules. When in doubt it shows the less certain status, never Done.
    pub fn next(&mut self, x: Signal, at: i64) {
        if self.status == Status::Ended { return }
        match x {
            Signal::Prompt { text, key, change } => self.prompt = Some(Prompt { at, text, key, change }),
            Signal::PromptGone => if self.prompt.is_some() { self.to(at, Status::Working, String::new()) },
            Signal::Tool { key } => {
                let other = matches!((self.prompt.as_ref().and_then(|p| p.key.as_ref()), &key), (Some(a), Some(b)) if a != b);
                if !other { self.to(at, Status::Working, String::new()) }
            }
            Signal::TurnStart { .. } => self.to(at, Status::Working, String::new()),
            Signal::TurnEnd { background, .. } if background > 0 => self.to(at, Status::Working, String::new()),
            Signal::TurnEnd { text, .. } => match question(text.as_deref().unwrap_or("")) { q if q.is_empty() => self.to(at, Status::Done, q), q => self.to(at, Status::NeedsYou, q) },
            Signal::Interrupt => self.to(at, Status::Idle, String::new()),
            Signal::Error(t) => { self.to(at, Status::NeedsYou, if t.is_empty() { "It stopped because of an error".into() } else { t }); self.failed = true }
            Signal::Chat(id) => self.chat = Some(id),
            Signal::Limits(_) => {}
            Signal::Seen => if self.status == Status::Done { self.status = Status::Idle },
            Signal::Output => { self.output_at = at; if self.status == Status::Quiet { self.status = Status::Working } }
            Signal::Tick => {
                // time the PC was asleep does not count as silence
                let slept = at - self.tick_at;
                self.tick_at = at;
                if slept > ASLEEP_MS { self.output_at += slept }
                if let Some(p) = &self.prompt { if at - p.at >= PROMPT_MS { self.status = Status::NeedsYou; self.note = p.text.clone() } }
                else if self.status == Status::Working && at - self.output_at >= if self.weak { QUIET_WEAK_MS } else { QUIET_MS } { self.status = Status::Quiet }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run(steps: &[(i64, Signal)]) -> State { let mut s = State::new(Agent::Claude, 0); for (at, x) in steps { s.next(x.clone(), *at) } s }
    fn prompt(key: &str) -> Signal { Signal::Prompt { text: "Allow Bash".into(), key: Some(key.into()), change: None } }
    fn start() -> Signal { Signal::TurnStart { text: String::new() } }

    #[test]
    fn an_error_is_known_as_one_until_the_next_turn() {
        let failed = run(&[(0, start()), (10, Signal::Error("rate limit: try again at 4pm".into()))]);
        assert_eq!((failed.status, failed.failed, failed.note.as_str()), (Status::NeedsYou, true, "rate limit: try again at 4pm"));
        let asked = run(&[(0, start()), (10, Signal::TurnEnd { text: Some("Should I push it?".into()), background: 0 })]);
        assert_eq!((asked.status, asked.failed), (Status::NeedsYou, false), "a question at the end is no error");
        assert!(!run(&[(0, start()), (10, Signal::Error(String::new())), (20, start())]).failed);
    }
    #[test]
    fn questions_are_found() {
        assert_eq!(question("Done with v1.2. Should I push it?"), "Should I push it?");
        assert_eq!(question("Which one?\n\n1. Red\n2. Blue"), "Which one?");
        assert_eq!(question("I asked \"why?\" and fixed it."), "I asked \"why?");
        assert_eq!(question("**Done** with `cart.ts`, should I __push__ it?"), "Done with cart.ts, should I push it?");
        assert_eq!(question("All done."), "");
        assert_eq!(question("Ready?\n\nI went ahead."), "");
    }
    #[test]
    fn a_prompt_counts_after_a_second_unless_answered() {
        assert_eq!(run(&[(0, start()), (10, prompt("a")), (500, Signal::Tick)]).status, Status::Working);
        assert_eq!(run(&[(0, start()), (10, prompt("a")), (1100, Signal::Tick)]).status, Status::NeedsYou);
        assert_eq!(run(&[(0, start()), (10, prompt("a")), (200, Signal::Tool { key: Some("a".into()) }), (1100, Signal::Tick)]).status, Status::Working);
        assert_eq!(run(&[(0, start()), (10, prompt("a")), (200, Signal::Tool { key: Some("b".into()) }), (1100, Signal::Tick)]).status, Status::NeedsYou);
    }
    #[test]
    fn silence_is_quiet_but_sleep_is_not() {
        let ticks = |to: i64| (1..=to).map(|n| (n * 5000, Signal::Tick)).collect::<Vec<_>>();
        assert_eq!(run(&[vec![(0, start())], ticks(61)].concat()).status, Status::Quiet);
        assert_eq!(run(&[(0, start()), (3_600_000, Signal::Tick)]).status, Status::Working);
        assert_eq!(run(&[(0, start()), (5, Signal::TurnEnd { text: Some("Fixed.".into()), background: 0 }), (6, Signal::Seen)]).status, Status::Idle);
    }
}
