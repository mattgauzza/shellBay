use super::db::{Done, rows};
use rusqlite::{Connection, ToSql};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Clone, Default)]
pub struct Filter {
    pub auto: bool,
    /// "command" also means PowerShell.
    pub agent: Option<String>,
    /// One project's folder, in lowercase.
    pub root: Option<String>,
    pub limit: i64,
    pub before: Option<i64>,
    /// Every matching line, not one for each chat.
    pub every: bool,
}

pub const COLUMNS: &str = "c.agent, c.chat_id AS chatId, CASE WHEN c.title = '' THEN substr(c.first_asked, 1, 80) ELSE c.title END AS title, c.cwd, c.project, c.root, CASE WHEN c.agent IN ('command', 'shell') THEN c.asked ELSE substr(c.asked, 1, 400) END AS asked, c.began, c.last AS at, c.turns";
const MATCHES: &str = "(:auto OR c.auto = 0) AND (:agent IS NULL OR c.agent = :agent OR (:agent = 'command' AND c.agent = 'shell')) AND (:root IS NULL OR lower(c.root) = :root)";

/// Chats, the latest first. Ones nobody said anything in are left out.
pub fn days(db: &Connection, f: &Filter) -> Done<Vec<Value>> {
    rows(db, &format!("SELECT {COLUMNS} FROM chat c WHERE c.turns > 0 AND {MATCHES} AND c.last < :before ORDER BY c.last DESC LIMIT :limit"),
        &[(":auto", &f.auto), (":agent", &f.agent), (":root", &f.root), (":before", &f.before.unwrap_or(i64::MAX)), (":limit", &f.limit)])
}

/// What was typed, as words that must all be there. Quotes keep any sign from being read as an instruction.
fn words(text: &str) -> Vec<String> { text.split_whitespace().map(|w| w.replace('"', " ").trim().to_owned()).filter(|w| w.chars().any(char::is_alphanumeric)).collect() }

/// The words around the first one that was looked for. SQLite can do this too, but goes through every match again for each line.
fn around(text: &str, looked: &[String]) -> String {
    const BEFORE: usize = 6;
    const WORDS: usize = 18;
    const LONGEST: usize = 400;
    let start = |w: &str| w.split(|c: char| !c.is_alphanumeric()).find(|p| !p.is_empty()).unwrap_or("").to_lowercase();
    let first: Vec<String> = looked.iter().map(|w| start(w)).collect();
    let hit = |w: &str| w.split(|c: char| !c.is_alphanumeric()).any(|p| !p.is_empty() && { let p = p.to_lowercase(); first.iter().any(|f| p.starts_with(f.as_str())) });
    let from = text.split_whitespace().position(hit).unwrap_or(0).saturating_sub(BEFORE);
    let mut rest = text.split_whitespace().skip(from);
    let cut = rest.by_ref().take(WORDS).collect::<Vec<_>>().join(" ");
    let long = cut.chars().count() > LONGEST;
    let cut = if long { cut.chars().take(LONGEST).collect() } else { cut };
    format!("{}{cut}{}", if from > 0 { "…" } else { "" }, if long || rest.next().is_some() { "…" } else { "" })
}

pub fn search(db: &Connection, text: &str, f: &Filter) -> Done<Vec<Value>> {
    let w = words(text);
    if w.is_empty() { return Ok(vec![]) }
    let only = format!("c.turns > 0 AND {MATCHES}");
    let base: Vec<(&str, &dyn ToSql)> = vec![(":auto", &f.auto), (":agent", &f.agent), (":root", &f.root), (":limit", &f.limit)];
    let mut found = vec![];
    if !f.every {
        let like: Vec<(String, String)> = w.iter().enumerate().map(|(i, x)| (format!(":w{i}"), format!("%{}%", x.to_lowercase().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")))).collect();
        let all = like.iter().map(|(n, _)| format!("lower(c.title || ' ' || c.cwd) LIKE {n} ESCAPE '\\'")).collect::<Vec<_>>().join(" AND ");
        let mut with = base.clone();
        with.extend(like.iter().map(|(n, v)| (n.as_str(), v as &dyn ToSql)));
        found = rows(db, &format!("SELECT {COLUMNS}, c.title AS line, 'title' AS who FROM chat c WHERE {only} AND {all} ORDER BY c.last DESC LIMIT :limit"), &with)?;
    }
    // one letter matches nearly everything, so it only looks at titles
    if w.iter().any(|x| x.chars().count() > 1) {
        let query = w.iter().map(|x| format!("\"{x}\"*")).collect::<Vec<_>>().join(" ");
        let (part, group) = if f.every { ("p.id", "") } else { ("max(p.id)", "GROUP BY p.chat") };
        let mut with = base;
        with.push((":query", &query));
        // CROSS JOIN keeps this order. Left to choose, SQLite goes through every match again for each chat, which takes minutes.
        let mut said = rows(db, &format!("SELECT {COLUMNS}, said.text AS line, p.who
            FROM (SELECT {part} AS part FROM said JOIN part p ON p.id = said.rowid JOIN chat c ON c.id = p.chat WHERE said MATCH :query AND {only} {group} ORDER BY c.last DESC LIMIT :limit) m
            CROSS JOIN part p ON p.id = m.part CROSS JOIN chat c ON c.id = p.chat CROSS JOIN said ON said.rowid = p.id ORDER BY c.last DESC, p.at DESC"), &with)?;
        for r in &mut said { let cut = around(r["line"].as_str().unwrap_or(""), &w); r["line"] = cut.into(); }
        if f.every { return Ok(said) }
        let key = |r: &Value| format!("{}{}", r["agent"], r["chatId"]);
        let there: HashSet<String> = found.iter().map(key).collect();
        found.extend(said.into_iter().filter(|r| !there.contains(&key(r))));
    }
    found.sort_by_key(|r| std::cmp::Reverse(r["at"].as_i64()));
    found.truncate(f.limit as usize);
    Ok(found)
}

/// The last few chats of each project, the project with the latest first.
pub fn latest(db: &Connection, projects: i64, each: i64, root: &Option<String>) -> Done<Vec<Value>> {
    rows(db, &format!("SELECT {COLUMNS} FROM (SELECT *, dense_rank() OVER (ORDER BY top DESC, place) AS nth FROM (
            SELECT id, lower(root) AS place, row_number() OVER (PARTITION BY lower(root) ORDER BY last DESC) AS n, max(last) OVER (PARTITION BY lower(root)) AS top
            FROM chat WHERE root <> '' AND auto = 0 AND turns > 0 AND (:root IS NULL OR lower(root) = :root))) p
        JOIN chat c ON c.id = p.id WHERE p.n <= :each AND p.nth <= :projects ORDER BY p.nth, p.n"), &[(":projects", &projects), (":each", &each), (":root", root)])
}

/// The folders someone worked in, the latest first. Those only scripts used are left out.
pub fn folders(db: &Connection) -> Done<Value> {
    let mut ask = db.prepare_cached("SELECT project, root FROM chat WHERE root <> '' AND auto = 0 AND turns > 0 GROUP BY lower(root) ORDER BY max(last) DESC LIMIT 400")?;
    let all = ask.query_map([], |r| Ok(json!({ "name": r.get::<_, String>(0)?, "root": r.get::<_, String>(1)? })))?.collect::<Result<Vec<_>, _>>()?;
    Ok(json!(all))
}

/// The projects there are chats of, the largest first.
pub fn projects(db: &Connection) -> Done<Value> {
    Ok(json!(rows(db, "SELECT max(project) AS name, max(root) AS root, count(*) AS chats, max(last) AS at FROM chat WHERE root <> '' AND auto = 0 GROUP BY lower(root) ORDER BY chats DESC LIMIT 300", &[])?))
}

#[test]
fn a_line_shows_the_words_around_the_match() {
    let w = |t: &str| words(t);
    let long = format!("{} Half-cents added up {}", "a ".repeat(50), "b ".repeat(50));
    let cut = around(&long, &w("cents"));
    assert!(cut.starts_with("…a a a a a a Half-cents added up b") && cut.ends_with("b…"), "{cut}");
    assert_eq!(around("Crème brûlée", &w("brulee")), "Crème brûlée", "one that is not found shows the beginning");
    assert_eq!(around(&"x".repeat(5000), &w("x")).chars().count(), 401);
}
