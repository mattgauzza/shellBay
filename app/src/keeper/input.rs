//! A local shadow experiment. Suggestions only go back to the draft preview.
use crate::base::aal::TOKENIZER;
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
};

pub const MAX: usize = 16384;
const KEY: &str = "Expand §1 literally as: ";

#[derive(Default, Clone, Serialize)]
pub struct Counts {
    n: usize,
    original: usize,
    exact: usize,
    edits: usize,
    shorter: usize,
    skipped: usize,
}
pub type Meter = Arc<Mutex<Counts>>;

#[derive(Serialize)]
pub struct Preview {
    original: usize,
    proposed: usize,
    text: Option<String>,
    exact: bool,
}

fn decode(wire: &str) -> Option<String> {
    let (term, rest) = wire.strip_prefix(KEY)?.split_once('\n')?;
    Some(rest.replace("§1", term))
}

// Compare repeated lines, paths and phrase windows. Bound both indexing and tokenization.
fn candidates(input: &str) -> Vec<&str> {
    let mut hits = HashMap::new();
    for line in input.lines() {
        let line = line.trim();
        if line.len() >= 28 {
            *hits.entry(line).or_insert(0usize) += 1;
        }
        let words: Vec<_> = line.split_whitespace().collect();
        for n in [1, 6, 12, 24] {
            for window in words.windows(n) {
                let start = window[0].as_ptr() as usize - line.as_ptr() as usize;
                let last = window[n - 1];
                let end = last.as_ptr() as usize - line.as_ptr() as usize + last.len();
                if end - start >= 28
                    && end - start <= 512
                    && (n != 1 || words.len() > 1)
                    && n != words.len()
                {
                    *hits.entry(&line[start..end]).or_insert(0) += 1;
                }
            }
        }
    }
    let mut top: Vec<_> = hits.into_iter().filter(|(_, n)| *n > 1).collect();
    top.sort_unstable_by_key(|(term, n)| (std::cmp::Reverse((n - 1) * term.len()), *term));
    top.into_iter().take(8).map(|(t, _)| t).collect()
}

// These are review suggestions, never evidence of semantic equivalence.
fn edit(input: &str) -> Option<String> {
    if input.contains([
        '\n', '`', '"', '/', '\\', '{', '}', '[', ']', '<', '>', '=', '@', '§',
    ]) || input.ends_with('?')
    {
        return None;
    }
    let lower = input.to_ascii_lowercase();
    let prefixes = [
        "i would like you to go ahead and ",
        "can you please go ahead and ",
        "could you please go ahead and ",
        "i would like you to ",
        "i want you to ",
        "can you please ",
        "could you please ",
        "please go ahead and ",
    ];
    let prefix = prefixes.iter().find(|p| lower.starts_with(**p))?;
    let tail = &input[prefix.len()..];
    let action = tail.split_whitespace().next()?.to_ascii_lowercase();
    if !matches!(
        action.as_str(),
        "review"
            | "check"
            | "compare"
            | "test"
            | "explain"
            | "summarize"
            | "summarise"
            | "verify"
            | "show"
            | "list"
            | "find"
            | "look"
            | "update"
            | "add"
            | "fix"
            | "run"
            | "build"
    ) {
        return None;
    }
    Some(format!("Please {tail}"))
}

pub fn analyze(input: &str) -> Preview {
    let enc = TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton);
    let count = |s: &str| enc.count_ordinary(s);
    let original = count(input);
    let mut best = Preview {
        original,
        proposed: original,
        text: None,
        exact: true,
    };
    if original < 6 || input.starts_with(['!', '/']) {
        return best;
    }
    if !input.contains('§') && input.len() >= 56 {
        for phrase in candidates(input) {
            if input.matches(phrase).count() < 2 {
                continue;
            }
            let wire = format!("{KEY}{phrase}\n{}", input.replace(phrase, "§1"));
            let proposed = count(&wire);
            if proposed < best.proposed && decode(&wire).as_deref() == Some(input) {
                best.proposed = proposed;
                best.text = Some(wire);
            }
        }
    }
    if best.text.is_none()
        && let Some(text) = edit(input)
    {
        let proposed = count(&text);
        if proposed < original {
            best = Preview {
                original,
                proposed,
                text: Some(text),
                exact: false,
            }
        }
    }
    best
}

pub fn observe(meter: &Meter, text: &str) {
    let p = analyze(text);
    if let Ok(mut totals) = meter.lock() {
        totals.n += 1;
        totals.original += p.original;
        let difference = p.original - p.proposed;
        if difference > 0 {
            totals.shorter += 1
        }
        if p.exact {
            totals.exact += difference
        } else {
            totals.edits += difference
        }
    }
}

pub fn skip(meter: &Meter) {
    if let Ok(mut c) = meter.lock() {
        c.skipped += 1
    }
}

// Optional per-chat semantic review. Only the explicit comparison sends data
// to the installed local worker. No prompt, embedding or match goes to disk.
use serde_json::{Value, json};
use std::{
    io::Write,
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Trial {
    pub meter: Meter,
    pub compare: Option<Comparison>,
}
#[derive(Default)]
pub struct Comparison {
    cwd: String,
    history: VecDeque<String>,
    last: Option<(String, Arc<Mutex<Value>>)>,
}
static BUSY: AtomicBool = AtomicBool::new(false);

fn paths() -> Option<(PathBuf, PathBuf)> {
    static CONFIG: std::sync::OnceLock<(PathBuf, PathBuf)> = std::sync::OnceLock::new();
    if let Some(found) = CONFIG.get() {
        return Some(found.clone());
    }
    let found = load_paths()?;
    let _ = CONFIG.set(found.clone());
    Some(found)
}
fn load_paths() -> Option<(PathBuf, PathBuf)> {
    let config = PathBuf::from(std::env::var_os("USERPROFILE")?).join(".empirical/aal-python.json");
    let script = PathBuf::from(std::env::var_os("APPDATA")?)
        .join("npm/node_modules/@empirical-gauzza/cli/lib/aal_embed.py");
    let value: Value = serde_json::from_slice(&std::fs::read(config).ok()?).ok()?;
    let python = PathBuf::from(value["python"].as_str()?);
    (python.is_absolute()
        && python.file_name()?.eq_ignore_ascii_case("python.exe")
        && python.is_file()
        && script.is_file())
    .then_some((python, script))
}

/// Whether what compares prompts is on this PC.
pub fn ready() -> bool {
    paths().is_some()
}

fn eligible(text: &str) -> bool {
    text.len() <= 512
        && (4..=64).contains(&text.split_whitespace().count())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" ,.?".contains(&b))
        && !text
            .to_lowercase()
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|w| {
                matches!(
                    w,
                    "password"
                        | "passwords"
                        | "token"
                        | "tokens"
                        | "credential"
                        | "credentials"
                        | "keys"
                        | "key"
                        | "secret"
                        | "secrets"
                        | "bearer"
                        | "apikey"
                        | "authorization"
                )
            })
}

fn similarity(draft: &str, history: &[String], result: &Arc<Mutex<Value>>) -> Option<Value> {
    let (python, script) = paths()?;
    let mut child = Command::new(python)
        .args(["-I", "-B"])
        .arg(&script)
        .current_dir(script.parent()?)
        .creation_flags(crate::base::home::NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = Instant::now();
    let bytes = serde_json::to_vec(&json!({"draft":draft,"history":history})).ok()?;
    let wrote = child.stdin.take()?.write_all(&bytes);
    loop {
        if wrote.is_err()
            || started.elapsed() > Duration::from_secs(90)
            || Arc::strong_count(result) == 1
        {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    if !output.status.success() {
        return None;
    }
    let rows: Vec<Value> = serde_json::from_slice(&output.stdout).ok()?;
    let mut related = vec![];
    for row in rows {
        let text = history.get(row["index"].as_u64()? as usize)?;
        let score = row["score"].as_f64()?;
        if (0.82..=1.001).contains(&score) {
            related.push(json!({"text":text,"score":score}));
        }
    }
    related.sort_by(|a, b| {
        b["score"]
            .as_f64()
            .partial_cmp(&a["score"].as_f64())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    related.truncate(3);
    Some(json!({"matches":related}))
}

impl Trial {
    /// Remembers this chat's prompts from now on, or forgets them. Those of another folder are forgotten.
    fn remember(&mut self, cwd: &str, on: bool) {
        if !on || self.compare.as_ref().is_some_and(|c| c.cwd != cwd) {
            self.compare = None
        }
        if on && self.compare.is_none() && ready() {
            self.compare = Some(Comparison {
                cwd: cwd.to_owned(),
                ..Default::default()
            });
        }
    }

    pub fn record(&mut self, cwd: &str, text: &str, similar: bool) {
        self.remember(cwd, similar);
        if let Some(c) = &mut self.compare
            && eligible(text)
        {
            c.history.retain(|t| t != text);
            if c.history.len() >= 32 {
                c.history.pop_front();
            }
            c.history.push_back(text.to_owned());
        }
    }

    pub fn report(&mut self, cwd: &str, m: &Value, active: bool, similar: bool) -> Value {
        self.remember(cwd, similar);
        let stats = self.meter.lock().ok().map(|c| c.clone());
        let mut report = json!({"enabled":true,"stats":stats,"semantic":self.compare.is_some(),"ready":ready()});
        if let Some(c) = &mut self.compare {
            report["samples"] = json!(c.history.len());
            if !active {
                c.last = None
            } else if let Some(draft) = m["compareDraft"].as_str() {
                if !eligible(draft) {
                    report["problem"] =
                        json!("Use a short, plain English draft of at least four words.")
                } else if c.history.is_empty() {
                    report["problem"] = json!("No eligible earlier prompts in this chat yet.")
                } else if BUSY.swap(true, Ordering::AcqRel) {
                    report["problem"] = json!("A comparison is running. Try again shortly.")
                } else {
                    let ticket = uuid::Uuid::new_v4().to_string();
                    let shared = Arc::new(Mutex::new(Value::Null));
                    c.last = Some((ticket.clone(), shared.clone()));
                    let history = c.history.iter().cloned().collect::<Vec<_>>();
                    let draft = draft.to_owned();
                    let started=std::thread::Builder::new().name("aal-compare".into()).spawn(move||{
                        let answer=std::panic::catch_unwind(|| similarity(&draft,&history,&shared)).ok().flatten();
                        if let Ok(mut r)=shared.lock(){*r=answer.unwrap_or_else(|| json!({"problem":"Local comparison failed. Check empirical aal setup."}))}
                        BUSY.store(false,Ordering::Release);
                    });
                    if started.is_err() {
                        BUSY.store(false, Ordering::Release);
                        report["problem"] = json!("Could not start comparison.")
                    } else {
                        report["ticket"] = json!(ticket)
                    }
                }
            } else if let Some(ticket) = m["comparison"].as_str()
                && let Some((last, result)) = &c.last
                && last == ticket
            {
                report["ticket"] = json!(ticket);
                report["result"] = result.lock().map(|r| r.clone()).unwrap_or(Value::Null);
            }
        }
        report
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_key_cost_and_boundaries() {
        let line = "R139: compare all four paintings against the previous blind baseline, then check saturation.";
        let input = format!("Before\n{line}\r\n{line}\n{line}\n{line}\nAfter");
        let p = analyze(&input);
        assert!(p.exact && p.proposed < p.original);
        let text = p.text.unwrap();
        assert_eq!(decode(&text).unwrap(), input);
        assert_eq!(p.proposed, TOKENIZER.get().unwrap().count_ordinary(&text));
        assert!(analyze(&format!("§1 {input}")).text.is_none());
        assert!(
            analyze("abcdefghijklmnopqrstuvwxyzabcd\nabcdefghijklmnopqrstuvwxyzabcd")
                .text
                .is_none()
        );
    }
    #[test]
    fn review_only() {
        let p = analyze(
            "I would like you to go ahead and review R139. Do not publish until both approve.",
        );
        assert_eq!(
            p.text.as_deref(),
            Some("Please review R139. Do not publish until both approve.")
        );
        assert!(!p.exact);
        for s in [
            "yes",
            "I want you to not publish",
            "Can you please review R139?",
            "I want you to run `code`",
            "I want you to check src/file",
            "/help",
        ] {
            assert!(analyze(s).text.is_none())
        }
    }

    #[test]
    fn private_history_is_opt_in_bounded_and_cleared() {
        let mut t = Trial::default();
        t.record("a", "Compare all four paintings blind", false);
        assert!(t.compare.is_none());
        t.compare = Some(Comparison {
            cwd: "a".into(),
            ..Default::default()
        });
        for text in [
            "Check my password, please",
            "check my API tokens",
            "look at my secret.",
            "look in C:/data please",
        ] {
            t.record("a", text, true);
        }
        assert!(t.compare.as_ref().unwrap().history.is_empty());
        for i in 0..40 {
            t.record("a", &format!("Review these private paintings {i}"), true);
        }
        let r = t.report("a", &json!({}), true, true);
        assert_eq!(r["samples"], 32);
        assert!(!r.to_string().contains("paintings"));
        t.record("b", "Review the new project", true);
        // what was said in the other folder is gone. Without MiniLM on this PC nothing is kept at all
        assert!(t.compare.as_ref().is_none_or(|c| c.cwd == "b" && c.history == ["Review the new project"]));
        t.compare = Some(Comparison {
            cwd: "b".into(),
            ..Default::default()
        });
        t.report("b", &json!({}), true, false);
        assert!(t.compare.is_none());
    }
}
