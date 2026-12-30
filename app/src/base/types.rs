use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent { Claude, Codex, Copilot, Shell, #[default] Command }
impl Agent {
    /// It keeps a chat that can be continued.
    pub fn chats(self) -> bool { !matches!(self, Agent::Shell | Agent::Command) }
    pub fn name(self) -> &'static str { match self { Agent::Claude => "claude", Agent::Codex => "codex", Agent::Copilot => "copilot", Agent::Shell => "shell", Agent::Command => "command" } }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status { NeedsYou, Working, Running, Quiet, Done, Idle, /** Put away while it only sat there, with what it ran kept to bring back. */ Asleep, /** Also one a newer shellBay knows and this one does not. */ #[default] #[serde(other)] Ended }

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TitleBy { User, Agent, #[default] Default }

/// Where a session runs when that is not this PC.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Remote {
    /// As in the SSH settings, or name@address.
    pub host: String,
    /// On the server. Empty for its usual one.
    pub folder: String,
    /// The chat shellBay gave the agent there.
    pub chat: Option<String>,
    /// The port forward this session carries.
    pub tunnel: Option<String>,
    /// The connection dropped.
    pub lost: bool,
}

/// Times are in milliseconds since 1970, as the window expects.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Session {
    pub id: String,
    pub agent: Agent,
    /// As the user typed it, for example "claude --model haiku". Empty for a plain shell.
    pub command: String,
    pub cwd: String,
    pub project: String,
    pub project_root: String,
    pub title: String,
    pub title_by: TitleBy,
    pub status: Status,
    /// The question or error behind the status, when known.
    pub note: String,
    /// The note says why it stopped with an error.
    pub failed: bool,
    /// The file and what would change in it, while it asks to edit one.
    pub asking: Option<serde_json::Value>,
    /// The plan's limits, as Claude's status line last gave them.
    pub limits: Option<serde_json::Value>,
    /// How many tokens its model can hold, when its agent said.
    pub fits: Option<u64>,
    pub chat_id: Option<String>,
    /// Another Claude account than the usual one.
    pub account: Option<String>,
    pub remote: Option<Remote>,
    pub created_at: i64,
    /// When it last got a request, began or stopped working, or ended. 0 when it never did.
    pub moved_at: i64,
    pub ended_at: Option<i64>,
    pub exit_code: Option<i64>,
    pub order: i64,
    /// In the main list. Closed sessions are kept, but listed apart.
    pub open: bool,
    pub closed_at: Option<i64>,
    /// It was running when the keeper stopped.
    pub interrupted: bool,
    /// It was working when that happened.
    pub midway: bool,
    /// The agent's chat has at least one message, so it can be continued.
    pub started: bool,
    /// A localhost address the session printed.
    pub url: Option<String>,
    /// The latest thing the person asked the agent for.
    pub asked: String,
    /// When it last printed anything, for a session that has gone quiet.
    pub quiet_since: Option<i64>,
    /// When it goes on by itself, while a usage limit holds it up.
    pub resumes_at: Option<i64>,
    /// True when permission prompts cannot be detected.
    pub weak: bool,
    /// Its agent runs as an engine that shellBay talks to in data, not in a terminal.
    pub engine: bool,
    /// It can run as an engine here, so a session in its terminal can go back to being one.
    pub engine_ok: bool,
    /// While it is asleep: the programs it left running that served a port, to start again when it wakes.
    pub slept: Vec<Saved>,
    /// The last message each other chat sent it through shellBay, newest last.
    pub heard: Vec<Heard>,
    /// The group of chats it talks with, the same for each of them. Empty when it is in none.
    pub group: String,
    /// Messages from its group that wait for Matt, who has not written to any of them for a while.
    pub held: Vec<String>,
    /// For a terminal an agent opened: the chat that opened it.
    pub opened_by: String,
    /// How many turns its engine has finished, so the window knows when a message it handed over has been answered.
    pub turns: u32,
    /// Its agent is using the browser in the side panel this turn.
    pub browsing: bool,
    /// A click or typing in the browser that waits for Matt to allow it.
    pub browser_ask: Option<BrowserAsk>,
    /// Its agent asked for the browser while the side panel had none.
    pub browser_want: bool,
}

/// A browser step waiting for Matt, as the card in the chat shows it.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BrowserAsk { pub id: String, pub text: String }

/// A program that served a port, as it was started.
/// A message from another chat: which, when, and its first words.
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Heard { pub from: String, pub at: i64, pub said: String }
#[derive(Clone, PartialEq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Saved { pub command: String, /** The program file, with its whole path. */ pub exe: String, pub folder: String, pub ports: Vec<u16> }

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Size { pub cols: u16, pub rows: u16 }

#[test]
fn a_state_from_a_newer_version_reads_as_ended() {
    let s: Session = serde_json::from_str(r#"{"id":"a","status":"resting"}"#).unwrap();
    assert_eq!(s.status, Status::Ended);
}
