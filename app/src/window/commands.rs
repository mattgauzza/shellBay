//! The commands that agents are running right now. They are still connected to the agent, so they are not among the programs it left behind.
use super::outside::{AGENTS, SHELLS, as_typed};
use crate::{base::{home::homes, logs::{log_of, time}, types::Agent, win::{self, Processes}}, re};
use serde_json::Value;
use std::{collections::HashMap, fs::File, io::{Read, Seek, SeekFrom}, path::Path, sync::Mutex};

/// One that has not ended. "Agent" is the process that runs it.
#[derive(Clone, Debug)]
pub struct Command { pub pid: u32, pub agent: u32, pub chat: Option<String>, pub session: Option<String>, pub text: String, pub at: i64 }

/// How much of the end of a log is read for what still runs.
const END: u64 = 4 << 20;
const FROM: [&str; 4] = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "SHELLBAY_SESSION", "CODEX_TOOL_CALL_ID"];
/// Claude's PowerShell gets its command through a file that is gone at once, so the log of the chat has to say what it is. Kept by process.
static KNOWN: Mutex<Option<HashMap<(u32, u64), (String, i64)>>> = Mutex::new(None);

pub fn list(all: &Processes) -> Vec<Command> {
    let is = |p: u32, name: &str| all.name(p).is_some_and(|n| n.eq_ignore_ascii_case(name));
    let shell = |p: u32| SHELLS.iter().any(|s| is(p, s.0));
    let (mut out, mut unnamed) = (vec![], HashMap::<String, Vec<(Command, u64, String)>>::new());
    for pid in all.all().filter(|p| shell(*p)) {
        let above = all.above(pid);
        let Some(agent) = above.iter().copied().find(|p| AGENTS.iter().any(|a| is(*p, a.0))) else { continue };
        let nested = above.iter().skip_while(|p| **p != agent).skip_while(|p| !shell(**p)).any(|p| AGENTS.iter().any(|a| is(*p, a.0)));
        // only the outermost one was started by the agent, and what an agent in a command runs is part of that command
        if nested || above.iter().take_while(|p| **p != agent).any(|p| shell(*p)) { continue }
        let (Some(line), Some(began)) = (win::command_of(pid), win::started(pid)) else { continue };
        let mut given = win::given(pid, &FROM).into_iter();
        let mut next = || given.next().flatten();
        let (claude, codex, session, call) = (next(), next(), next(), next());
        let one = |text: String, pid: u32| Command { pid, agent, chat: claude.clone().or_else(|| codex.clone()), session: session.clone(), text, at: win::unix(began) };
        if is(agent, "claude.exe") {
            if let Some(text) = in_bash(&line) { out.push(one(text, pid)) }
            else if line.contains("CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT") && let Some(chat) = &claude {
                // the shell inside is the one that prints
                let inner = all.under(pid).into_iter().find(|p| shell(*p)).unwrap_or(pid);
                unnamed.entry(chat.clone()).or_default().push((one(String::new(), inner), began, task(&line)));
            }
        } else if call.is_some() && let Some(text) = in_codex(&line) { out.push(one(text, pid)) }
    }
    let mut known = KNOWN.lock().unwrap();
    let known = known.get_or_insert_default();
    known.retain(|(p, began), _| win::started(*p) == Some(*began));
    for (chat, mut l) in unnamed {
        l.sort_by_key(|c| c.1);
        let key = |c: &Command, began: u64| (c.pid, win::started(c.pid).unwrap_or(began));
        if l.iter().any(|(c, b, _)| !known.contains_key(&key(c, *b))) {
            let log = log_of(Agent::Claude, &chat, &homes()).and_then(|f| end(&f)).unwrap_or_default();
            let (tasks, waiting) = told(&log);
            // Claude keeps a shell ready for the next command, which is the youngest, so those that wait for an answer go to the older ones
            let mut waiting = waiting.into_iter();
            for (c, b, id) in &mut l {
                let k = key(c, *b);
                let found = if let Some(t) = tasks.get(id) { known.entry(k).or_insert_with(|| t.clone()).clone() } else if let Some(t) = known.get(&k) { t.clone() } else if let Some(t) = waiting.next() { t } else { continue };
                (c.text, c.at) = found;
            }
        } else { for (c, b, _) in &mut l { if let Some(t) = known.get(&key(c, *b)) { (c.text, c.at) = t.clone() } } }
        out.extend(l.into_iter().map(|c| c.0).filter(|c| !c.text.is_empty()));
    }
    for c in &mut out { c.text = short(&c.text) }
    out.retain(|c| !c.text.is_empty());
    out
}
/// Without the steps before it that only say where, because the folder is shown apart from it.
fn short(text: &str) -> String {
    let c = as_typed(text);
    let rest = re!(r#"^(?:(?:cd|Set-Location|export)\s+(?:[^\s"';&]|"[^"]*"|'[^']*')+\s*(?:;|&&)\s*)+"#).replace(&c, "").into_owned();
    if rest.is_empty() { c } else { rest }
}
fn end(f: &Path) -> Option<String> {
    let mut f = File::open(f).ok()?;
    let size = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(size.saturating_sub(END))).ok()?;
    let mut b = vec![];
    f.take(END).read_to_end(&mut b).ok()?;
    Some(String::from_utf8_lossy(&b).into_owned())
}
/// The number Claude gives a command, from the file its output goes to.
fn task(line: &str) -> String { re!(r"\\tasks\\([\w-]+)\.output").captures(line).ok().flatten().map(|c| c[1].to_owned()).unwrap_or_default() }
/// The PowerShell commands in a log: those that went to the background by their number, and those without an answer yet, the oldest first.
fn told(log: &str) -> (HashMap<String, (String, i64)>, Vec<(String, i64)>) {
    let (mut asked, mut tasks) = (Vec::<(String, (String, i64))>::new(), HashMap::new());
    for line in log.lines().filter(|l| l.contains("\"PowerShell\"") || l.contains("\"tool_result\"")) {
        let Ok(m) = serde_json::from_str::<Value>(line) else { continue };
        for b in m["message"]["content"].as_array().into_iter().flatten() {
            if b["type"] == "tool_use" && b["name"] == "PowerShell" {
                asked.push((b["id"].as_str().unwrap_or("").into(), (b["input"]["command"].as_str().unwrap_or("").into(), time(m["timestamp"].as_str().unwrap_or("")))));
            } else if b["type"] == "tool_result" && let Some(i) = asked.iter().position(|a| b["tool_use_id"] == a.0.as_str()) {
                let (_, what) = asked.remove(i);
                let said = b["content"].as_str().map(str::to_owned).unwrap_or_else(|| b["content"][0]["text"].as_str().unwrap_or("").into());
                if let Some(c) = re!(r"background with ID: ([\w-]+)").captures(said.as_str()).ok().flatten() { tasks.insert(c[1].to_owned(), what); }
            }
        }
    }
    (tasks, asked.into_iter().map(|a| a.1).collect())
}
/// What Claude's Bash was told to do, which is in single quotes in a longer command.
fn in_bash(line: &str) -> Option<String> {
    let (_, mut rest) = line.split_once("{ eval '")?;
    let mut out = String::new();
    loop {
        let (a, b) = rest.split_once('\'')?;
        out.push_str(a);
        let Some(more) = b.strip_prefix(r#"\"'\"'"#) else { break };
        out.push('\'');
        rest = more;
    }
    Some(out.replace("\\\"", "\""))
}
fn in_codex(line: &str) -> Option<String> {
    let c = re!(r#"(?is)\s-(?:command|lc|c)\s+(.+)$"#).captures(line).ok().flatten()?[1].trim().to_owned();
    let c = c.strip_prefix('"').and_then(|c| c.strip_suffix('"')).map_or(c.clone(), |c| c.replace("\\\"", "\""));
    Some(re!(r"(?is)^try \{ \[Console\]::OutputEncoding=.*?\} catch \{\}\s*").replace(&c, "").into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn what_an_agents_shell_was_told_is_found() {
        assert_eq!(in_bash(r#""C:\Program Files\Git\bin\bash.exe" -c "source /c/x.sh || true && _cc_keep=/c/U && { eval 'sleep 5; echo '\"'\"'a b'\"'\"' \"c\"' < /dev/null; } && { case ${PWD-} in /?) false;; esac && pwd -PW >| /c/x-cwd; }""#).unwrap(), r#"sleep 5; echo 'a b' "c""#);
        assert!(in_bash(r#"bash.exe -c "npm test""#).is_none());
        assert_eq!(in_codex("\"C:\\W\\powershell.exe\" -NoProfile -Command \"try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\nStart-Sleep 25\"").unwrap(), "Start-Sleep 25");
        for (from, to) in [(r#"cd /m/a; export PATH="$HOME/x y:$PATH"; bash ship.sh"#, "bash ship.sh"), ("cd 'C:\\a b' && npm test", "npm test"), ("cd /m/a", "cd /m/a"), ("cdk deploy; x", "cdk deploy; x")] { assert_eq!(short(from), to) }
        assert_eq!(task(r#"cmd.exe /c "pwsh.exe" > "C:\T\claude\x\tasks\bqvbzw4fd.output" 2>&1"#), "bqvbzw4fd");
    }
    #[test]
    fn the_log_says_what_powershell_runs() {
        let ask = |id: &str, c: &str| format!(r#"{{"type":"assistant","timestamp":"1970-01-01T00:00:05Z","message":{{"content":[{{"type":"tool_use","id":"{id}","name":"PowerShell","input":{{"command":"{c}"}}}}]}}}}"#);
        let answer = |id: &str, t: &str| format!(r#"{{"type":"user","message":{{"content":[{{"type":"tool_result","tool_use_id":"{id}","content":"{t}"}}]}}}}"#);
        let (tasks, waiting) = told(&[ask("a", "Get-Date"), answer("a", "today"), ask("b", "npm run dev"), answer("b", "Command running in background with ID: b12. Output is"), ask("c", "Start-Sleep 100")].join("\n"));
        assert_eq!(tasks, HashMap::from([("b12".to_owned(), ("npm run dev".to_owned(), 5000))]));
        assert_eq!(waiting, [("Start-Sleep 100".to_owned(), 5000)]);
    }
}
