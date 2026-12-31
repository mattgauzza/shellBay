//! AAL for shellBay letters. Each shortened letter is self-contained. No model
//! needs a separate dictionary or a previous conversation to read it.
use std::collections::{HashMap, HashSet};

pub const FOOT: &str = "\n\n[To answer, use shellBay's send_message tool with to: ";
const DIRECT: &str = "\n\n[send_message to sender by name]";
const GROUP: &str = "\n\n[send_message to sender by name or \"group\"]";
const KEY: &str = "[AAL field X = ";

pub static TOKENIZER: std::sync::OnceLock<&'static tiktoken_rs::CoreBPE> = std::sync::OnceLock::new();

fn split(text: &str) -> Option<(&str, &str, String, &'static str)> {
    let (front, rest) = text.split_once("]\n\n")?;
    // Auto-titled chats sometimes contain a quoted message from another chat.
    // The closing quote precedes the routing clause. Verify the exact footer
    // before sending anything compact, including the name's interior quotes.
    let (name, details) = header(front)?;
    let (suffix, short) = if details.starts_with(" to the group with ") {
        (format!("{FOOT}\"{name}\", or to: \"group\" for everyone.]"), GROUP)
    } else if details.starts_with(", a ") {
        (format!("{FOOT}\"{name}\".]"), DIRECT)
    } else { return None };
    Some((front, rest, suffix, short))
}

pub fn group_body(text: &str) -> Option<&str> {
    let (_, rest, suffix, short) = split(text)?;
    if short != GROUP { return None }
    rest.strip_suffix(&suffix)
}

fn header(front: &str) -> Option<(&str, &str)> {
    let title = front.strip_prefix("[Message from \"")?;
    let (name, details) = title.rmatch_indices('"').find_map(|(i, _)| {
        let rest = &title[i+1..];
        (rest.starts_with(", a ") || rest.starts_with(" to the group with ")).then_some((&title[..i], rest))
    })?;
    if name.is_empty() || name.matches('"').count() % 2 != 0 || front.contains('\n') { return None }
    Some((name, details))
}

pub fn sender(text: &str) -> Option<&str> {
    let (front, rest, suffix, _) = split(text)?;
    rest.strip_suffix(&suffix)?;
    Some(header(front)?.0)
}

const TERM: &str = "[AAL term ";
/// Counterfactual delivery with the same short reply instructions but no vocabulary.
pub fn without_vocabulary(full:&str)->Option<String>{
    let (front,rest,suffix,short)=split(full)?;
    Some(format!("{front}]\n\n{}{short}",rest.strip_suffix(&suffix)?))
}
pub fn has_term(text:&str)->bool { text.contains(&format!("]\n\n{TERM}")) }
pub fn valid_term(code:&str, phrase:&str)->bool {
    code.strip_prefix("§A").is_some_and(|s|s.len()==6 && s.bytes().all(|b|b.is_ascii_digit()))
        && (28..=96).contains(&phrase.len()) && phrase.split_whitespace().count()>=4
        && phrase.bytes().all(|b|b.is_ascii_alphabetic() || b==b' ' || b==b'-')
}

pub fn encode_term(full:&str, code:&str, phrase:&str)->Option<String> {
    let (front,rest,suffix,short)=split(full)?;
    let body=rest.strip_suffix(&suffix)?;
    if body.len()>16000 || body.contains(['§','`','/','\\','"','@','{','}']) || body.starts_with("[AAL ")
        || !valid_term(code,phrase) || body.matches(phrase).count()<2 {return None}
    for (i,_) in body.match_indices(phrase) {
        if body[..i].ends_with(|c:char| c.is_alphanumeric() || c=='_') ||
           body[i+phrase.len()..].starts_with(|c:char| c.is_alphanumeric() || c=='_') {return None}
    }
    let encoded=format!("{TERM}{code} = {phrase}]\n{}",body.replace(phrase,code));
    let tokenizer=TOKENIZER.get()?;
    if tokenizer.count_ordinary(&encoded)>=tokenizer.count_ordinary(body){return None}
    let wire=format!("{front}]\n\n{encoded}{short}");
    let cost=tokenizer.count_ordinary(&wire);
    (cost<tokenizer.count_ordinary(full) && cost<tokenizer.count_ordinary(&without_vocabulary(full)?)
        && expand(&wire).as_deref()==Some(full)).then_some(wire)
}

pub fn expand(text: &str) -> Option<String> {
    let (front, rest, suffix, short) = split(text)?;
    let body = rest.strip_suffix(short)?;
    let original = if let Some(encoded) = body.strip_prefix(TERM) {
        let (key, rows) = encoded.split_once("]\n")?;
        let (code, phrase) = key.split_once(" = ")?;
        if !valid_term(code,phrase) || !rows.contains(code) { return None }
        rows.replace(code,phrase)
    } else if let Some(encoded) = body.strip_prefix(KEY) {
        let (label, rows) = encoded.split_once("]\n")?;
        if !valid(label) { return None }
        rows.split('\n').map(|row| match row.strip_prefix("X: ") {
            Some(value) => format!("{label}: {value}"),
            None => row.to_owned()
        }).collect::<Vec<_>>().join("\n")
    } else { body.to_owned() };
    Some(format!("{front}]\n\n{original}{suffix}"))
}

fn valid(label: &str) -> bool {
    (16..=100).contains(&label.len()) && label.split_whitespace().count() >= 3
        && label.bytes().all(|b| b.is_ascii_alphabetic() || b == b' ')
}

// Only simple records qualify. Code, free prose and literal X fields are opaque.
fn labels(body: &str) -> HashMap<&str, usize> {
    let mut counts = HashMap::new();
    for line in body.lines() {
        let Some((label, _)) = line.split_once(": ") else { return HashMap::new() };
        if !valid(label) || counts.len() >= 32 { return HashMap::new() }
        *counts.entry(label).or_insert(0) += 1;
    }
    counts
}

#[derive(Default)]
pub struct Learner {
    // Bound memory and isolate sender, audience, working folder and recipient run.
    routes: HashMap<(u64, String), HashSet<String>>,
}

impl Learner {
    pub fn forget(&mut self, run: u64) {
        self.routes.retain(|(id, _), _| *id != run);
    }

    pub fn compact(&mut self, run: u64, text: &str) -> Option<String> {
        let (front, rest, suffix, short) = split(text)?;
        let body = rest.strip_suffix(&suffix)?;
        if front.len() > 2048 || text.len() > 16384 || (body.starts_with(KEY) || body.starts_with(TERM)) { return None }
        let route = (run, front.to_owned());
        if self.routes.len() >= 128 && !self.routes.contains_key(&route) { self.routes.clear() }
        let fields = labels(body);
        let known = self.routes.entry(route).or_default();
        let repeated = known.contains("");
        let label = fields.iter().filter(|(k, n)| **n >= 3 && known.contains(**k))
            .max_by_key(|(k, n)| (k.len() * **n, **k)).map(|(k, _)| *k);
        if known.len() > 64 { known.clear() }
        known.insert(String::new());
        known.extend(fields.keys().map(|s| s.to_string()));
        if !repeated { return None }
        let tokenizer = TOKENIZER.get()?;
        let count = |s: &str| tokenizer.count_ordinary(s);
        let mut best = format!("{front}]\n\n{body}{short}");
        if let Some(k) = label {
            let rows = body.split('\n').map(|line| match line.strip_prefix(k).and_then(|v| v.strip_prefix(": ")) {
                Some(value) => format!("X: {value}"),
                None => line.to_owned(),
            }).collect::<Vec<_>>().join("\n");
            let candidate = format!("{front}]\n\n{KEY}{k}]\n{rows}{short}");
            if count(&candidate) < count(&best) { best = candidate }
        }
        (count(&best) < count(text) && expand(&best).as_deref() == Some(text)).then_some(best)
    }
}

pub fn has_key(text: &str) -> bool { text.contains(&format!("]\n\n{KEY}")) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn learns_labels_only_within_a_route_and_includes_a_standalone_key() {
        TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton);
        let mut l = Learner::default();
        let body = (0..8).map(|i| format!("Painting regression review for baseline revision: subject {i}")).collect::<Vec<_>>().join("\n");
        let full = format!("[Message from \"Reviewer\", a Claude chat in shellBay, working in C:\\test]\n\n{body}{FOOT}\"Reviewer\".]");
        assert!(l.compact(1, &full).is_none());
        let short = l.compact(1, &full).unwrap();
        assert!(has_key(&short));
        assert_eq!(expand(&short), Some(full.clone()));
        assert_eq!(super::super::logs::letter(&short), Some(("Reviewer".into(), body)));
        assert!(l.compact(2, &full).is_none());
        assert!(l.compact(1, &full.replace("Reviewer", "Other")).is_none());
        assert!(l.compact(1, &full.replace("test", "another")).is_none());
        assert!(l.compact(1, &full.replace("Reviewer", "Unclear\"name")).is_none());
    }

    #[test]
    fn quoted_sender_is_preserved() {
        TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton);
        let mut learner = Learner::default();
        let name = "[Message from \"Reviewer\" about the canvas";
        let letter = format!("[Message from \"{name}\", a Claude chat in shellBay, working in C:\\work]\n\nProceed{FOOT}\"{name}\".]");
        assert!(learner.compact(1, &letter).is_none());
        let short = learner.compact(1, &letter).unwrap();
        assert_eq!(expand(&short), Some(letter.clone()));
        assert_eq!(super::super::logs::letter(&short), Some((name.into(), "Proceed".into())));
        assert!(learner.compact(1, &letter.replace("to: \"[Message", "to: \"[Different")).is_none());
    }

    #[test]
    fn preserves_prose_and_literal_codes_and_declines_malformed_letters() {
        TOKENIZER.get_or_init(tiktoken_rs::o200k_base_singleton);
        let mut l = Learner::default();
        let make = |body: &str| format!("[Message from \"Anna\" to the group with B and C, a Claude chat in shellBay, working in C:\\test]\n\n{body}{FOOT}\"Anna\", or to: \"group\" for everyone.]");
        l.compact(4, &make("start"));
        let full = make("X: do NOT publish.\n\nCode: foo()\n\n[send_message to sender by name]");
        let short = l.compact(4, &full).unwrap();
        assert!(!has_key(&short));
        assert!(short.ends_with(GROUP));
        assert_eq!(expand(&short), Some(full));
        assert!(l.compact(4, &make("[AAL field X = test]")).is_none());
        assert!(l.compact(4, "plain text").is_none());
        assert!(l.compact(4, &make(&"x".repeat(20000))).is_none());
    }
}
