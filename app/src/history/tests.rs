use super::{backup::*, cleanup::*, copies::*, db::*, folder::refuse, importer::*, moments::*, search::*, settings};
use crate::base::{home::Homes, logs::time, types::*};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{cell::Cell, fs, io::Write, ops::Deref, path::{Path, PathBuf}, time::Duration};

const NOW: &str = "2026-12-16T12:00:00Z";
fn now() -> i64 { time(NOW) }
fn id(n: usize) -> String { format!("{n:08}-0000-4000-8000-000000000000") }

/// A made-up home with a history in it. None of it is real.
struct Place { dir: PathBuf, at: Homes, db: Connection, copies: Copies }
impl Drop for Place { fn drop(&mut self) { let db = std::mem::replace(&mut self.db, Connection::open_in_memory().unwrap()); drop(db); let _ = fs::remove_dir_all(&self.dir); } }
impl Deref for Place { type Target = Connection; fn deref(&self) -> &Connection { &self.db } }
fn place() -> Place {
    let dir = std::env::temp_dir().join(format!("shellbay-test-{}", uuid::Uuid::new_v4()));
    let at = Homes { more: vec![], claude: dir.join("c"), codex: dir.join("x"), copilot: dir.join("p") };
    fs::create_dir_all(at.claude.join("projects").join("a")).unwrap();
    let db = open_db(&dir.join("history.db")).unwrap().0;
    Place { copies: Copies { dir: dir.join("copies"), claudes: vec![at.claude.clone()] }, dir, at, db }
}
fn put(f: &Path, text: &str) { fs::create_dir_all(f.parent().unwrap()).unwrap(); fs::OpenOptions::new().create(true).append(true).open(f).unwrap().write_all(text.as_bytes()).unwrap() }
/// One line of a log, some minutes before now.
fn line(mut m: Value, minutes: i64) -> String {
    let stamp: String = Connection::open_in_memory().unwrap().query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', ?, 'unixepoch')", [(now() / 1000) - minutes * 60], |r| r.get(0)).unwrap();
    m["timestamp"] = json!(stamp);
    format!("{m}\n")
}
fn you(text: &str, minutes: i64) -> String { line(json!({ "type": "user", "cwd": "C:\\x", "entrypoint": "cli", "message": { "content": text } }), minutes) }
fn agent(text: &str, minutes: i64) -> String { line(json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": text }] } }), minutes) }
fn title(t: &str) -> String { format!("{}\n", json!({ "type": "ai-title", "aiTitle": t })) }
impl Place {
    fn file(&self, n: usize) -> PathBuf { self.at.claude.join("projects").join("a").join(format!("{}.jsonl", id(n))) }
    fn add(&self, n: usize, lines: &[String]) { put(&self.file(n), &lines.concat()) }
    fn import(&self) -> Tally { import_all(&self.db, &self.at, &Options { stop: &|| false, pause: Duration::ZERO, progress: &|_, _| {} }).unwrap() }
    fn read(&self) { self.import(); assert_eq!(self.copies.all(&self.db, &|| false).unwrap(), 0) }
    fn find(&self, text: &str) -> Vec<Value> { search(&self.db, text, &all()).unwrap() }
    fn lines(&self, text: &str) -> usize { search(&self.db, text, &Filter { every: true, ..all() }).unwrap().len() }
    fn days(&self) -> Vec<Value> { days(&self.db, &all()).unwrap() }
    fn copy(&self, n: usize) -> PathBuf { self.copies.path("claude", &id(n)).unwrap() }
}
fn all() -> Filter { Filter { limit: 500, ..Filter::default() } }
fn titles(v: &[Value]) -> Vec<&str> { v.iter().map(|x| x["title"].as_str().unwrap()).collect() }
fn chats(v: &[Value]) -> Vec<String> { v.iter().map(|x| x["chatId"].as_str().unwrap().to_owned()).collect() }
fn one(n: usize) -> Ref { ("claude".into(), id(n)) }

#[test]
fn chats_are_read_listed_and_found() {
    let p = place();
    p.add(1, &[you("Fix the cart rounding", 60), agent("The total was rounded twice.", 59), title("Cart total")]);
    p.add(2, &[you("Why is checkout slow?", 1800), title("Slow checkout")]);
    p.add(3, &[line(json!({ "type": "user", "entrypoint": "sdk-cli", "message": { "content": "scripted cart job" } }), 5), title("Nightly")]);
    put(&p.at.codex.join(format!("sessions\\2026\\12\\16\\rollout-x-{}.jsonl", id(4))), &[line(json!({ "type": "session_meta", "payload": { "cwd": "C:\\x", "source": "cli" } }), 20), line(json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "text": "Add cart tests" }] } }), 20)].concat());
    put(&p.at.codex.join("session_index.jsonl"), &format!("{}\n", json!({ "id": id(4), "thread_name": "Cart tests" })));
    p.import();
    assert_eq!(titles(&p.days()), ["Cart tests", "Cart total", "Slow checkout"]);
    assert_eq!(titles(&days(&p, &Filter { auto: true, ..all() }).unwrap())[0], "Nightly");
    assert_eq!(titles(&days(&p, &Filter { agent: Some("codex".into()), ..all() }).unwrap()), ["Cart tests"]);
    let hit = &p.find("rounded twice")[0];
    assert_eq!((&hit["title"], &hit["agent"], &hit["cwd"], &hit["who"]), (&json!("Cart total"), &json!("claude"), &json!("C:\\x"), &json!("agent")));
    assert!(hit["line"].as_str().unwrap().contains("rounded"));
    assert_eq!(titles(&p.find("cart")), ["Cart tests", "Cart total"]);
    assert!(p.find("cart missing").is_empty());
    assert_eq!(titles(&p.find("round")), ["Cart total"], "the beginning of a word is enough");
    assert_eq!(titles(&p.find("slow")), ["Slow checkout"], "titles count too");
    assert_eq!(p.days()[1]["asked"], "Fix the cart rounding");
}

#[test]
fn only_what_is_new_is_read() {
    let p = place();
    let whole = you("zebra two é", 8);
    p.add(1, &[you("zebra one", 9), whole[..40].into()]);
    p.import(); p.import();
    assert_eq!(p.lines("zebra"), 1);
    p.add(1, &[whole[40..].into()]);
    assert_eq!((p.import().files, p.lines("zebra"), p.import().files), (1, 2, 0));
    // replaced by another file
    fs::remove_file(p.file(1)).unwrap();
    p.add(1, &[you("second", 1)]);
    p.import();
    assert_eq!((p.lines("zebra"), p.lines("second")), (0, 1));
}

#[test]
fn a_stopped_import_goes_on_where_it_was() {
    let p = place();
    for n in 1..=5 { p.add(n, &[you(&format!("zebra {n}"), n as i64)]) }
    let seen = Cell::new(0);
    import_all(&p, &p.at, &Options { stop: &|| seen.get() >= 2, pause: Duration::ZERO, progress: &|d, _| seen.set(d) }).unwrap();
    assert_eq!(p.find("zebra").len(), 2);
    p.import();
    assert_eq!(p.find("zebra").len(), 5);
}

#[test]
fn any_text_can_be_searched_for() {
    let p = place();
    p.add(1, &[you("open C:\\a b\\it's \"quoted\" AND -x NOT near* (ok) café", 1)]);
    p.import();
    for q in ["\"", "*", "(", ":", "^", "   ", "💥", "a\"b", "NOT", "%", "_", "\\"] { search(&p, q, &all()).unwrap(); }
    for q in ["AND", "-x", "C:\\a b", "it's", "\"quoted\"", "cafe", "near*"] { assert_eq!(p.find(q).len(), 1, "{q}") }
}

#[test]
fn many_matches_in_one_chat_do_not_push_others_out() {
    let p = place();
    p.add(1, &[you("zebra in an old chat", 5000)]);
    p.add(2, &(0..3000).map(|i| agent(&format!("zebra number {i}"), 60)).chain([you("more", 59)]).collect::<Vec<_>>());
    p.import();
    assert_eq!(chats(&p.find("zebra")), [id(2), id(1)]);
}

#[test]
fn chats_that_begin_alike_count_as_automated() {
    let p = place();
    for n in 1..=5 { p.add(n, &[you(&format!("You are the custodian agent for this project. Your instructions: {n}"), n as i64)]) }
    p.add(6, &[you("You are right", 9)]);
    p.import();
    assert_eq!(chats(&p.days()), [id(6)]);
    p.add(1, &[you("now do this", 1), you("and this", 1)]); // someone went on with it
    p.import();
    assert_eq!(chats(&p.days()), [id(1), id(6)]);
}

#[test]
fn a_damaged_database_is_set_aside() {
    let p = place();
    let file = p.dir.join("bad").join("history.db");
    put(&file, &"this is not a database, and it is long enough to be read as one".repeat(40));
    let (db, new) = open_db(&file).unwrap();
    assert!(new && days(&db, &all()).unwrap().is_empty());
    assert!(fs::read_dir(p.dir.join("bad")).unwrap().flatten().any(|f| f.file_name().to_string_lossy().starts_with("history.damaged-")));
}

fn session(n: i64) -> Session { Session { id: format!("s{n}"), command: format!("run {n}"), title: format!("Run {n}"), cwd: "C:\\x".into(), project: "x".into(), project_root: "C:\\x".into(), created_at: 1000 + n, open: true, order: n, ..Session::default() } }
fn chat(n: usize) -> Session { Session { agent: Agent::Claude, chat_id: Some(id(n)), started: true, title: "Cart".into(), ..session(n as i64) } }
fn shape(v: &[Value]) -> Vec<(i64, Vec<&str>)> { v.iter().map(|m| (m["at"].as_i64().unwrap_or(0), titles(m["items"].as_array().unwrap()))).collect() }

#[test]
fn a_moment_is_kept_when_what_is_open_changes() {
    let p = place();
    let (a, b, c) = (session(1), session(2), chat(3));
    assert!(!take_moment(&p, [], 5).unwrap(), "nothing open is nothing to go back to");
    assert!(take_moment(&p, [&b, &a], 10).unwrap());
    assert!(!take_moment(&p, [&a, &b], 20).unwrap(), "nothing changed");
    assert!(take_moment(&p, [&a, &b, &c], 30).unwrap());
    let (closed, unasked) = (Session { open: false, ..session(4) }, Session { agent: Agent::Codex, ..session(5) });
    assert!(!take_moment(&p, [&a, &b, &c, &closed, &unasked], 50).unwrap(), "closed ones, and chats that never began, do not count");
    let got = moments(&p, 10, None).unwrap();
    assert_eq!(shape(&got), [(30, vec!["Run 1", "Run 2", "Cart"]), (10, vec!["Run 1", "Run 2"])]);
    assert_eq!(got[1]["items"][0]["asked"], "run 1");
    assert_eq!(shape(&moments(&p, 10, Some(30)).unwrap()).len(), 1);
}

#[test]
fn collections_are_saved_and_changed() {
    let p = place();
    take_moment(&p, [&session(1), &session(2)], 10).unwrap();
    let r = |n: i64| ("command".to_owned(), format!("s{n}"));
    let c = save_collection(&p, "  Monday  work ", &[r(1), r(2)]).unwrap();
    assert!(save_collection(&p, "   ", &[]).unwrap_err().to_string().contains("name"));
    assert!(save_collection(&p, "monday WORK", &[]).unwrap_err().to_string().contains("already"));
    rename_collection(&p, c, "Tuesday").unwrap();
    take_moment(&p, [&session(3)], 20).unwrap();
    add_to(&p, c, &[r(3)]).unwrap(); add_to(&p, c, &[r(3)]).unwrap();
    drop_from(&p, c, &r(1)).unwrap();
    let got = collections(&p).unwrap();
    assert_eq!((got[0]["name"].as_str(), shape(&got)), (Some("Tuesday"), vec![(0, vec!["Run 2", "Run 3"])]));
    drop_collection(&p, c).unwrap();
    assert_eq!((collections(&p).unwrap().len(), moments(&p, 9, None).unwrap().len()), (0, 2), "the timeline is not touched");
}

#[test]
fn a_copy_grows_and_is_put_back_exactly() {
    let p = place();
    p.add(1, &[you("first é", 1)]);
    p.read();
    for i in 0..3 { p.add(1, &[you(&format!("more {i} {}", "x".repeat(50_000)), 1)]); p.read() }
    p.add(1, &["{\"unfinished".into()]);
    p.read();
    put(&p.copy(1), "left by a crash");
    p.add(1, &["\":1}\n".into(), you("last", 1)]);
    p.read();
    let whole = fs::read(p.file(1)).unwrap();
    let back = || p.copies.put_back(&p, &id(1)).unwrap();
    assert_eq!(back(), "here");
    fs::remove_file(p.file(1)).unwrap();
    assert_eq!(back(), "back");
    assert!(fs::read(p.file(1)).unwrap() == whole, "every byte is the same");
    assert_eq!(fs::read_dir(p.file(1).parent().unwrap()).unwrap().count(), 1, "nothing else is left there");
    assert_eq!(p.copies.put_back(&p, &id(9)).unwrap(), "unknown");
    // a damaged copy is never put back
    fs::remove_file(p.file(1)).unwrap();
    let b = fs::read(p.copy(1)).unwrap();
    fs::write(p.copy(1), &b[..b.len() - 6]).unwrap();
    assert_eq!((back(), p.file(1).exists()), ("gone", false));
}

/// Windows' clock can stand still for 15 ms, so what is written right after a chat was read can carry the same time.
#[test]
fn what_is_added_at_the_same_moment_is_not_missed() {
    let p = place();
    p.add(1, &[you("the first", 1)]); p.read();
    let at = fs::metadata(p.file(1)).unwrap().modified().unwrap();
    p.add(1, &[you("a zebra crossed", 1)]);
    fs::OpenOptions::new().write(true).open(p.file(1)).unwrap().set_modified(at).unwrap();
    p.read();
    assert_eq!(p.lines("zebra"), 1);
    assert_eq!(p.import().files, 0, "and then there is nothing new");
}

#[test]
fn a_replaced_chat_keeps_the_copy_made_before() {
    let p = place();
    p.add(1, &[you("a long first version that had everything in it", 1)]); p.read();
    fs::remove_file(p.file(1)).unwrap();
    p.add(1, &[you("new", 1)]); p.read();
    assert_eq!(fs::read_dir(p.dir.join("copies").join("claude")).unwrap().count(), 2);
}

#[test]
fn cleanup_asks_first_then_trims_what_is_old() {
    let p = place();
    for n in 1..=30 { p.add(n, &[you(&format!("zebra {n}"), if n <= 2 { 400 } else { 10 } * 1440)]) }
    p.add(1, &[title("Old chat")]);
    p.read();
    add_to(&p, save_collection(&p, "Keep", &[]).unwrap(), &[one(2)]).unwrap();
    assert_eq!(due(&p, now()).unwrap().iter().map(|d| d.chat_id.clone()).collect::<Vec<_>>(), [id(1)]);
    assert_eq!(daily(&p, &p.copies, now()).unwrap(), Some(json!({ "count": 1, "why": "first" })));
    assert_eq!(p.find("zebra").len(), 30, "nothing was trimmed yet");
    clean_now(&p, &p.copies, now()).unwrap();
    assert_eq!((p.find("zebra").len(), p.copy(1).exists(), p.file(1).exists()), (29, false, true));
    assert!(chats(&p.days()).contains(&id(1)), "it is still listed");
    p.read();
    assert_eq!(p.find("zebra").len(), 29, "reading again does not bring the text back");
    assert_eq!(daily(&p, &p.copies, now() + DAY).unwrap(), None, "later ones do not ask");
    p.add(1, &[you("zebra again", 1)]); p.read();
    assert!(chats(&p.find("zebra 1")).contains(&id(1)), "going on with it brings it back whole");
}

#[test]
fn cleanup_stops_for_many_and_for_a_clock_that_jumped() {
    let p = place();
    for n in 1..=20 { p.add(n, &[you(&format!("zebra {n}"), if n <= 3 { 400 } else { 10 } * 1440)]) }
    p.read();
    settings::set(&p, settings::APPROVED, true).unwrap(); settings::set(&p, settings::CLEANED, now() - DAY).unwrap();
    let why = |t: i64| daily(&p, &p.copies, t).unwrap().map(|w| w["why"].as_str().unwrap().to_owned());
    assert_eq!(why(now()).as_deref(), Some("many"));
    assert_eq!(why(now() + 300 * DAY).as_deref(), Some("clock"));
    assert_eq!(why(now() - 9 * DAY).as_deref(), Some("clock"));
    assert_eq!(p.find("zebra").len(), 20);
    settings::set(&p, settings::KEEP, 0).unwrap();
    assert_eq!(why(now()), None, "forever");
}

#[test]
fn a_deleted_chat_leaves_everything_and_does_not_come_back() {
    let p = place();
    p.add(1, &[you("secret plans", 1)]); p.add(2, &[you("other", 1)]); p.read();
    // its row is written anew, with more in it each time, and must leave no older copy behind
    for n in 1..30 { p.execute("UPDATE chat SET asked = ? WHERE chat_id = ?", [format!("secret plans {}", "x".repeat(n * 20)), id(1)]).unwrap(); }
    take_moment(&p, [&chat(1)], 1).unwrap(); take_moment(&p, [&chat(1), &chat(2)], 2).unwrap();
    save_collection(&p, "Both", &[one(1), one(2)]).unwrap();
    remove(&p, &p.copies, &one(1)).unwrap();
    p.add(1, &[you("secret more", 1)]); p.read();
    assert!(p.find("secret").is_empty());
    let items = |v: Vec<Value>| v.iter().map(|m| chats(m["items"].as_array().unwrap())).collect::<Vec<_>>();
    assert_eq!(items(moments(&p, 9, None).unwrap()), [[id(2)]]);
    assert_eq!(items(collections(&p).unwrap()), [[id(2)]]);
    assert!(!p.copy(1).exists() && p.file(1).exists());
    for f in ["history.db", "history.db-wal"] { if let Ok(b) = fs::read(p.dir.join(f)) { assert!(!b.windows(12).any(|w| w == b"secret plans"), "nothing is left in {f}") } }
}

#[test]
fn a_project_can_be_left_out_and_taken_in_again() {
    let p = place();
    settings::set_off(&p, "C:\\X", true).unwrap();
    p.add(1, &[you("zebra", 1)]); p.read();
    assert!(p.find("zebra").is_empty() && !p.copy(1).exists());
    settings::set_off(&p, "c:\\x", false).unwrap(); p.read();
    assert!(p.find("zebra").len() == 1 && p.copy(1).exists());
}

#[test]
fn a_backup_brings_back_what_cannot_be_read_again() {
    let p = place();
    p.add(1, &[you("hello", 1)]); p.add(2, &[you("deleted by its agent", 1)]); p.read();
    fs::remove_file(p.file(2)).unwrap();
    take_moment(&p, [&Session { title: "Dev".into(), command: "npm run dev".into(), ..session(1) }, &Session { title: "My name".into(), title_by: TitleBy::User, order: 2, ..chat(1) }], now()).unwrap();
    save_collection(&p, "Work", &[("command".into(), "s1".into()), one(1)]).unwrap();
    settings::set(&p, settings::KEEP, 730).unwrap();
    let dir = p.dir.join("backups");
    for d in 0..9 { backup(&p, &dir, now() - d * DAY).unwrap(); }
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 7);
    let db = open_db(&p.dir.join("new.db")).unwrap().0;
    assert!(restore(&db, &dir));
    let got = collections(&db).unwrap();
    assert_eq!((got[0]["name"].as_str(), shape(&got)), (Some("Work"), vec![(0, vec!["Dev", "My name"])]));
    assert_eq!((moments(&db, 5, None).unwrap().len(), settings::keep_days(&db).unwrap()), (1, 730));
    import_all(&db, &p.at, &Options { stop: &|| false, pause: Duration::ZERO, progress: &|_, _| {} }).unwrap();
    assert_eq!(titles(&search(&db, "hello", &all()).unwrap()), ["My name"]);
    assert_eq!(search(&db, "npm run", &all()).unwrap().len(), 1);
    assert_eq!(p.copies.put_back(&db, &id(2)).unwrap(), "back");
}

#[test]
fn network_and_synced_folders_are_refused() {
    let p = place();
    for f in ["\\\\server\\share\\x", "C:\\Users\\a\\OneDrive\\x", "C:\\Users\\a\\OneDrive - Work\\x", "D:\\Dropbox\\x", "G:\\My Drive\\x", "relative"] { assert!(refuse(Path::new(f)).is_some(), "{f}") }
    assert!(refuse(&p.dir.join("missing")).is_some());
    assert_eq!(refuse(&p.dir), None);
}

#[test]
fn the_history_can_be_moved() {
    use super::folder::{find, move_to, remove_old};
    let p = place();
    p.add(1, &[you("hello", 1)]); p.read();
    p.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
    let to = p.dir.join("elsewhere"); fs::create_dir(&to).unwrap();
    let dir = move_to(&p.dir, &p.dir, &to).unwrap();
    assert_eq!(find(&p.dir).unwrap(), dir);
    let db = open_db(&dir.join("history.db")).unwrap().0;
    assert_eq!(search(&db, "hello", &all()).unwrap().len(), 1);
    remove_old(&p.dir, &dir);
    assert!(!p.dir.join("copies").exists() && dir.join("copies").exists() && p.file(1).exists());
    drop(db); fs::remove_file(dir.join("history.db")).unwrap();
    assert!(find(&p.dir).is_err(), "a missing history is not taken for an empty one");
}

#[test]
fn each_project_has_its_last_few_chats() {
    let p = place();
    let at = |n: usize, folder: &str, minutes: i64, by: &str| p.add(n, &[line(json!({ "type": "user", "cwd": folder, "entrypoint": by, "message": { "content": format!("ask {n}") } }), minutes), title(&format!("chat {n}"))]);
    let (shop, site) = (r"C:\shellbay test shop", r"C:\shellbay test site");
    at(1, shop, 50, "cli"); at(2, shop, 40, "cli"); at(3, shop, 30, "cli"); at(4, site, 5, "cli"); at(5, site, 1, "sdk-cli");
    p.import();
    assert_eq!(titles(&super::search::latest(&p.db, 10, 2, &None).unwrap()), ["chat 4", "chat 3", "chat 2"], "scripts do not count");
    assert_eq!(titles(&super::search::latest(&p.db, 1, 2, &None).unwrap()), ["chat 4"], "only so many projects");
    assert_eq!(titles(&super::search::latest(&p.db, 10, 9, &Some(shop.to_lowercase())).unwrap()).len(), 3);
}
