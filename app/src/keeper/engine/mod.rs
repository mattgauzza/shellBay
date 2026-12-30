//! Agents that run as an engine: shellBay sends them data and reads data back, with no terminal.
pub mod claude;
pub mod codex;

use super::launch::Env;
use crate::base::{home::NO_WINDOW, win};
use serde::Serialize;
use serde_json::Value;
use std::{io::{self, BufRead, BufReader, Write}, os::windows::process::CommandExt, path::Path, process::{ChildStdin, Command, Stdio}, sync::{Arc, Mutex}};

/// What an engine says, the same for every agent.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "k", rename_all = "camelCase")]
pub enum Event {
    /// More of the reply it is writing.
    Text { d: String },
    /// A step begins: a command, an edit, a tool. "n" ties it to its end.
    Step { n: String, tool: String, about: String },
    StepEnd { n: String, out: String, failed: bool },
    /// A file it changed, with the change.
    File { path: String, diff: String },
    /// It asks to do something. "always" when it can be allowed for good.
    Ask { ask: String, tool: String, about: String, input: Value, always: bool },
    /// An ask was answered, here or in another window.
    Asked { ask: String },
    Turn,
    TurnEnd { failed: Option<String> },
    /// The models and permission modes it offers.
    /// What it offers: models, permission modes, and the commands and skills it takes after "/" as an engine.
    Choices { models: Vec<Choice>, modes: Vec<String>, commands: Vec<Offer> },
    /// The model, effort and permission mode it uses now.
    Now { model: String, effort: String, mode: String },
    /// It would not do what it was asked, such as a mode it was not started to allow.
    Refused { why: String },
    Limits { v: Value },
    /// How many tokens its model can hold.
    Fits { n: u64 },
    Plan { items: Value },
    Exit { code: i64 },
}
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Choice { pub id: String, pub name: String, pub efforts: Vec<String>, /** The model it stands for, as the agent reports it while it works. */ pub resolved: String, /** What it is for, in the agent's words. */ pub about: String }
/// A command or skill it takes after "/", with what it is for and what goes after it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Offer { pub name: String, pub about: String, pub hint: String }

/// What the person asks of an engine.
#[derive(Clone, Debug, PartialEq)]
pub enum Ask { Say(String), Answer { ask: String, allow: Allow },
    /// Answers to questions it asks, by question, as the labels chosen or the words written.
    Choose { ask: String, answers: serde_json::Map<String, serde_json::Value> }, Set { model: Option<String>, effort: Option<String>, mode: Option<String> }, Stop }
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Allow { Once, Always, Deny }

/// The engine's program, with its input and output as pipes.
pub struct Proc { pub pid: u32, input: Arc<Mutex<Option<ChildStdin>>> }
impl Proc {
    /// `over` is given its exit code and the last line it wrote to its errors, which may say why it stopped.
    pub fn start(file: &Path, args: &[String], cwd: &str, env: &Env, line: impl Fn(String) + Send + 'static, over: impl FnOnce(i64, String) + Send + 'static) -> io::Result<Proc> {
        let mut child = Command::new(file).args(args).current_dir(cwd).env_clear().envs(env).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).creation_flags(NO_WINDOW).spawn()?;
        let (out, err, input) = (child.stdout.take(), child.stderr.take(), child.stdin.take());
        let last = err.map(|err| std::thread::spawn(move || BufReader::new(err).lines().map_while(Result::ok).filter(|l| !l.trim().is_empty()).last().unwrap_or_default()));
        let pid = child.id();
        std::thread::spawn(move || {
            if let Some(out) = out { for l in BufReader::new(out).lines() { match l { Ok(l) => line(l), Err(_) => break } } }
            let code = child.wait().ok().and_then(|s| s.code()).map_or(-1, i64::from);
            over(code, last.and_then(|t| t.join().ok()).unwrap_or_default());
        });
        Ok(Proc { pid, input: Arc::new(Mutex::new(input)) })
    }
    /// One line of data. Nothing happens once it has ended.
    pub fn send(&self, line: &str) {
        if let Ok(mut i) = self.input.lock() && let Some(w) = i.as_mut() && (writeln!(w, "{line}").and_then(|_| w.flush())).is_err() { *i = None }
    }
    pub fn kill(&self) { if let Ok(mut i) = self.input.lock() { *i = None } win::end_tree(self.pid) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};
    #[test]
    fn a_process_echoes_lines_and_reports_its_end() {
        let (said, heard) = mpsc::channel();
        let (ended, end) = mpsc::channel();
        let env: Env = std::env::vars().collect();
        let p = Proc::start(Path::new("node"), &["-e".into(), "process.stdin.on('data',d=>process.stdout.write(d))".into()], ".", &env, move |l| { let _ = said.send(l); }, move |c, _| { let _ = ended.send(c); }).unwrap();
        p.send("one"); p.send("two");
        let got: Vec<String> = (0..2).map(|_| heard.recv_timeout(Duration::from_secs(10)).unwrap()).collect();
        assert_eq!(got, ["one", "two"]);
        p.kill();
        assert!(end.recv_timeout(Duration::from_secs(10)).is_ok(), "its end is reported");
    }
}
