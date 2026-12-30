//! Empirical learns asynchronously. Only definitions taught to this sender can
//! be used in a send. Held messages always contain the expanded source.
use crate::base::{aal, home::NO_WINDOW, text::hex, types::Session};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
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
    hints: u64,
    uses: u64,
    cost: usize,
    avoided: usize,
    issued: HashMap<(String, String), String>,
    error: bool,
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
                self.scopes.clear()
            }
            let state = self.scopes.entry(key).or_default();
            state.error = terms.is_none();
            state.terms = terms.unwrap_or_default();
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
                for (i, _) in body.match_indices(&t.code) {
                    let word = |c: char| c.is_alphanumeric() || c == '_';
                    if body[..i].ends_with(word) || body[i + t.code.len()..].starts_with(word) {
                        return None;
                    }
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
                    .max_by_key(|t| count(&t.phrase).saturating_sub(count(&t.code)));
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
