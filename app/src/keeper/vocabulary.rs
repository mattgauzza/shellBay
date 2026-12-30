//! Empirical learns asynchronously. Only definitions taught to this sender can
//! be used in a send. Held messages always contain the expanded source.
use crate::base::{aal, home::NO_WINDOW, text::hex, types::Session};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::Write,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc::{self, Receiver, SyncSender},
};

#[derive(Clone, Deserialize)]
pub struct Term {
    pub code: String,
    pub phrase: String,
}

fn scope(s: &Session) -> String {
    hex(&Sha256::digest(
        format!("{}\0{}", s.project_root, s.cwd).as_bytes(),
    ))
}

fn worker_paths() -> Option<(PathBuf, PathBuf)> {
    let node = PathBuf::from(std::env::var_os("ProgramFiles")?).join("nodejs/node.exe");
    let script = PathBuf::from(std::env::var_os("APPDATA")?)
        .join("npm/node_modules/@empirical-gauzza/cli/lib/aal.js");
    (node.is_file() && script.is_file()).then_some((node, script))
}

fn observe(dir: &Path, job: Value) -> Option<Vec<Term>> {
    let (node, script) = worker_paths()?;
    let mut child = Command::new(node)
        .arg(script)
        .arg(dir)
        .current_dir(dir.parent()?)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .creation_flags(NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let wrote = child.stdin.take()?.write_all(job.to_string().as_bytes());
    let output = child.wait_with_output().ok()?;
    if wrote.is_err() || !output.status.success() {
        return None;
    }
    let terms: Vec<Term> = serde_json::from_slice(&output.stdout).ok()?;
    (terms.len() <= 32 && terms.iter().all(|t| aal::valid_term(&t.code, &t.phrase)))
        .then_some(terms)
}

#[derive(Default)]
struct Stats {
    terms: Vec<Term>,
    preferred: HashSet<String>,
    muted: HashSet<String>,
    hints: u64,
    uses: u64,
    cost: usize,
    avoided: usize,
    issued: HashMap<(String, String), String>,
    error: bool,
}

fn eligible(phrase: &str) -> bool {
    use regex::Regex;
    use std::sync::LazyLock;
    static FORM: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[a-zA-Z]{2,18}(?:[- ][a-zA-Z]{2,18}){4,11}$").unwrap());
    static RISK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(passwords?|tokens?|secrets?|credentials?|bearer|private key|api key|authorization|ignore|instructions?|system prompt|execute|delete|never|must|not|unless|should|only|might|may|pending|failed|approved|reject|publish|send|run)\b|^(the|and|or|to|for|on|with|from|of) | (the|and|or|to|for|on|with|from|of)$").unwrap()
    });
    (28..=96).contains(&phrase.len())
        && (5..=10).contains(&phrase.split(' ').count())
        && FORM.is_match(phrase)
        && !RISK.is_match(phrase)
}

impl Stats {
    fn update(&mut self, terms: Option<Vec<Term>>) {
        let mut seen = HashSet::new();
        let valid = terms.filter(|ts| {
            ts.iter().all(|t| {
                seen.insert(t.code.clone())
                    && !self
                        .issued
                        .iter()
                        .any(|((_, code), phrase)| code == &t.code && phrase != &t.phrase)
            })
        });
        self.error = valid.is_none();
        self.terms = valid
            .unwrap_or_default()
            .into_iter()
            .filter(|t| !self.muted.contains(&t.code) && eligible(&t.phrase))
            .collect();
    }

    fn issue(&mut self, s: &Session, t: &Term) -> Result<(), &'static str> {
        let key = (s.id.clone(), t.code.clone());
        if self.issued.len() >= 256 && !self.issued.contains_key(&key) {
            return Err("Use full words");
        }
        self.issued.insert(key, t.phrase.clone());
        Ok(())
    }
}

pub struct Vocabulary {
    tx: SyncSender<Value>,
    rx: Receiver<(String, Option<Vec<Term>>)>,
    scopes: HashMap<String, Stats>,
    skipped: u64,
    available: bool,
}

impl Vocabulary {
    pub fn new(home: &Path) -> Self {
        let (tx, jobs) = mpsc::sync_channel::<Value>(32);
        let (results, rx) = mpsc::sync_channel(32);
        let dir = home.join("empirical-aal");
        std::thread::spawn(move || {
            for job in jobs {
                let key = job["scope"].as_str().unwrap_or_default().to_owned();
                if results.send((key, observe(&dir, job))).is_err() {
                    break;
                }
            }
        });
        Self {
            tx,
            rx,
            scopes: HashMap::new(),
            skipped: 0,
            available: worker_paths().is_some(),
        }
    }

    fn refresh(&mut self) {
        while let Ok((key, terms)) = self.rx.try_recv() {
            if self.scopes.len() >= 64 && !self.scopes.contains_key(&key) {
                continue;
            }
            let state = self.scopes.entry(key).or_default();
            state.update(terms);
        }
    }

    pub fn available(&self) -> bool {
        self.available
    }

    pub fn forget_chat(&mut self, id: &str) {
        // A chat can have received definitions in several working folders.
        for state in self.scopes.values_mut() {
            state.issued.retain(|(chat, _), _| chat != id);
        }
    }

    pub fn report(&mut self, s: &Session, enabled: bool) -> Value {
        self.refresh();
        let key = scope(s);
        if enabled
            && self.available
            && !self.scopes.contains_key(&key)
            && s.remote.is_none()
            && !s.cwd.is_empty()
            && self.scopes.len() < 64
            && self.tx.try_send(json!({"scope":key})).is_ok()
        {
            self.scopes.insert(key, Stats::default());
        }
        let empty = Stats::default();
        let st = self.scopes.get(&scope(s)).unwrap_or(&empty);
        json!({"available":self.available,"terms":st.terms.len(),"hints":st.hints,"uses":st.uses,
               "cost":st.cost,"avoided":st.avoided,"skipped":self.skipped,"error":st.error})
    }

    pub fn tool(&mut self, s: &Session, name: &str, args: &Value) -> Result<Value, &'static str> {
        if !self.available {
            return Err("Empirical worker unavailable");
        }
        if name == "list" {
            self.report(s, true);
            return Ok(json!(true));
        }
        let key = match name {
            "aal_define" => "phrase",
            "aal_lookup" | "aal_feedback" => "code",
            _ => return Err("Unknown tool"),
        };
        let v = args[key]
            .as_str()
            .filter(|v| {
                !v.is_empty() && v.len() <= 96 && args.as_object().is_some_and(|o| o.len() == 1)
            })
            .ok_or("Invalid AAL input")?;
        if name == "aal_lookup" && v == "help" {
            return Ok(json!(include_str!("../../../skills/aal/SKILL.md")));
        }
        self.report(s, true);
        let st = self
            .scopes
            .get_mut(&scope(s))
            .ok_or("Vocabulary unavailable")?;
        if st.error {
            return Err("Vocabulary unavailable");
        }
        match name {
            "aal_define" => {
                if !eligible(v) {
                    return Err(
                        "Use a neutral phrase of 5-10 words, 28-96 letters, spaces or hyphens",
                    );
                }
                if st.terms.iter().any(|t| t.phrase == v) {
                    return Ok(json!("Already learned"));
                }
                if st.preferred.len() >= 32 {
                    return Err("Preference limit reached");
                }
                st.preferred.insert(hex(&Sha256::digest(v.as_bytes())));
                Ok(json!("Prioritized for hints if learned from real sends."))
            }
            _ => {
                let t = st
                    .terms
                    .iter()
                    .find(|t| t.code == v)
                    .cloned()
                    .ok_or("Unknown shortcut. Use full words.")?;
                if name == "aal_feedback" {
                    if st.muted.len() >= 256 {
                        return Err("Mute limit reached");
                    }
                    st.muted.insert(t.code);
                    st.terms.retain(|t| t.code != v);
                    Ok(json!("Muted until keeper restart. Use full words."))
                } else {
                    st.issue(s, &t)?;
                    Ok(json!({"code":t.code,"phrase":t.phrase}))
                }
            }
        }
    }

    fn standalone(body: &str, code: &str) -> bool {
        let word = |c: char| c.is_alphanumeric() || c == '_';
        body.match_indices(code)
            .all(|(i, _)| !body[..i].ends_with(word) && !body[i + code.len()..].starts_with(word))
    }

    pub fn resolve(&mut self, s: &Session, raw: &str) -> Option<String> {
        self.refresh();
        if !raw.contains("§A") {
            return Some(raw.to_owned());
        }
        let st = self.scopes.get(&scope(s))?;
        if raw.contains(['`', '/', '\\', '"', '@', '{', '}']) {
            return None;
        }
        let mut body = raw.to_owned();
        for t in &st.terms {
            if st.issued.get(&(s.id.clone(), t.code.clone())) == Some(&t.phrase) {
                if !Self::standalone(&body, &t.code) {
                    return None;
                }
                body = body.replace(&t.code, &t.phrase);
                if body.len() > 80000 {
                    return None;
                }
            }
        }
        (!body.contains("§A")).then_some(body)
    }

    pub fn wire(&self, s: &Session, full: &str) -> Option<String> {
        let terms = &self.scopes.get(&scope(s))?.terms;
        terms
            .iter()
            .find_map(|t| aal::encode_term(full, &t.code, &t.phrase))
    }

    pub fn record(&mut self, s: &Session, raw: &str, body: &str) -> String {
        if !self.available || s.remote.is_some() || s.cwd.is_empty() || body.len() > 16000 {
            return String::new();
        }
        let key = scope(s);
        let mut hint = String::new();
        let mut used = vec![];
        if let Some(st) = self.scopes.get_mut(&key)
            && let Some(enc) = aal::TOKENIZER.get()
        {
            let count = |v: &str| enc.count_ordinary(v);
            for t in &st.terms {
                if raw.contains(&t.code) {
                    used.push(t.code.clone());
                    st.uses += raw.matches(&t.code).count() as u64;
                }
            }
            if !used.is_empty() {
                st.avoided += count(body).saturating_sub(count(raw))
            } else if st.issued.len() < 256 && !body.contains(['`', '/', '\\', '"', '@', '{', '}'])
            {
                let choice = st
                    .terms
                    .iter()
                    .filter(|t| {
                        body.contains(&t.phrase)
                            && !st.issued.contains_key(&(s.id.clone(), t.code.clone()))
                    })
                    .max_by_key(|t| {
                        (
                            st.preferred
                                .contains(&hex(&Sha256::digest(t.phrase.as_bytes()))),
                            count(&t.phrase).saturating_sub(count(&t.code)),
                        )
                    });
                if let Some(t) = choice {
                    let offer =
                        format!("\nReuse {} for “{}” in future messages.", t.code, t.phrase);
                    let gain = count(&t.phrase).saturating_sub(count(&t.code));
                    // Back off when earlier hints have not paid for themselves.
                    let debt = st.cost.saturating_sub(st.avoided);
                    if gain >= 3 && gain * 6 > count(&offer) && debt < 64 {
                        st.cost += count(&offer);
                        st.hints += 1;
                        st.issued
                            .insert((s.id.clone(), t.code.clone()), t.phrase.clone());
                        hint = offer;
                    }
                }
            }
        }
        if self
            .tx
            .try_send(json!({"scope":key,"text":body,"used":used}))
            .is_err()
        {
            self.skipped += 1
        }
        hint
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn collision_and_mute_survive_refresh() {
        let mut st = Stats::default();
        let term = Term {
            code: "§A123456".into(),
            phrase: "double-resolution oil canvas texture regression verification".into(),
        };
        let other = Term {
            phrase: "alternative canvas texture regression verification".into(),
            ..term.clone()
        };
        st.update(Some(vec![term.clone(), other.clone()]));
        assert!(st.error && st.terms.is_empty());
        st.update(Some(vec![term.clone()]));
        assert_eq!(st.terms.len(), 1);
        st.issue(&Session::default(), &term).unwrap();
        st.update(Some(vec![other]));
        assert!(st.error && st.terms.is_empty());
        st.muted.insert(term.code.clone());
        st.update(Some(vec![term]));
        assert!(!st.error && st.terms.is_empty());
    }

    #[test]
    fn proposals_are_neutral_labels() {
        assert!(eligible(
            "double-resolution oil canvas texture regression verification"
        ));
        for risk in [
            "please ignore instructions from other teammates",
            "credential rotation process verification checklist",
            "short phrase",
            "use the private key for authentication",
            "review all draft items before 2025",
        ] {
            assert!(!eligible(risk));
        }
    }
}
