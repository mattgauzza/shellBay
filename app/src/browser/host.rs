//! The helper Chrome starts for shellBay's extension. It passes what shellBay asks to the extension and the answers back.
//! Chrome talks to it in frames on stdin and stdout; shellBay's parts talk to it on its own pipe, browser-<pid>.
use crate::base::wire::{self, Heard, Peer};
use serde_json::{Value, json};
use std::{collections::HashMap, io::{self, Read, Write}, sync::{Arc, Mutex}, time::Duration};
use tokio::sync::mpsc;

/// What a frame to Chrome may hold: Chrome refuses more.
const MOST_OUT: usize = 1 << 20;
/// What Chrome may send in one frame.
const MOST_IN: u32 = 64 << 20;
/// How long a command may take before shellBay is told Chrome didn't answer.
const ANSWER: Duration = Duration::from_secs(30);

/// One message from Chrome, or None when Chrome has gone.
pub fn read_frame(r: &mut impl Read) -> io::Result<Option<Value>> {
    let mut n = [0u8; 4];
    if let Err(e) = r.read_exact(&mut n) { return if e.kind() == io::ErrorKind::UnexpectedEof { Ok(None) } else { Err(e) } }
    let n = u32::from_le_bytes(n);
    if n > MOST_IN { return Err(io::Error::other("Chrome sent too much at once")) }
    let mut b = vec![0; n as usize];
    r.read_exact(&mut b)?;
    Ok(Some(serde_json::from_slice(&b)?))
}

/// One message to Chrome: its length, then its JSON.
pub fn write_frame(w: &mut impl Write, v: &Value) -> io::Result<()> {
    let b = serde_json::to_vec(v)?;
    if b.len() > MOST_OUT { return Err(io::Error::other("too much for Chrome at once")) }
    w.write_all(&(b.len() as u32).to_le_bytes())?;
    w.write_all(&b)?;
    w.flush()
}

/// How long to wait before trying the keeper again after this many tries failed in a row.
pub fn wait_after(fails: u32) -> Duration { Duration::from_secs((1u64 << fails.saturating_sub(1).min(3)).min(5)) }

/// Started by Chrome for shellBay's extension.
/// Chrome starts the helper with Chrome's own environment, so it can't say which shellBay it is for.
/// The helper's manifest, which Chrome found through the registry, is in that shellBay's home: the helper works from there.
pub fn find_home() {
    if std::env::var_os("SHELLBAY_HOME").is_some_and(|v| !v.is_empty()) { return }
    let root = std::env::var("SHELLBAY_BROWSER_REG").unwrap_or_else(|_| r"Software\Google\Chrome".into());
    let key = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(format!(r"{root}\NativeMessagingHosts\com.shellbay.browser"));
    let Some(home) = key.and_then(|k| k.get_value::<String, _>("")).ok().and_then(|m| std::path::Path::new(&m).parent().map(|p| p.to_owned())) else { return };
    // nothing else runs yet in this process
    unsafe { std::env::set_var("SHELLBAY_HOME", home) }
}

pub fn run() {
    if crate::base::start::run_from_copy() { return }
    let (to, from) = mpsc::unbounded_channel();
    // Chrome's side: frames in on one thread, out on another
    let (out, mut outbox) = mpsc::unbounded_channel::<Value>();
    std::thread::spawn(move || { let mut o = io::stdout().lock(); while let Some(m) = outbox.blocking_recv() { if write_frame(&mut o, &m).is_err() { break } } });
    let tell = to.clone();
    std::thread::spawn(move || { let mut i = io::stdin().lock(); while let Ok(Some(m)) = read_frame(&mut i) { let _ = tell.send(m); } let _ = tell.send(Value::Null); });
    serve(Arc::new(move |m| { let _ = out.send(m); }), to, from);
}

/// A helper with a pretend Chrome, for tests: it answers every command at once and keeps a list of what it was asked.
pub fn run_pretend() {
    let (to, from) = mpsc::unbounded_channel();
    let home = crate::base::home::home();
    let back = to.clone();
    let (log, token_at) = (home.join("pretend-chrome.log"), home.join("pretend-chrome-token"));
    // the pretend Chrome window writes the token from its start page here, as the extension would report it
    let tell = to.clone();
    std::thread::spawn(move || {
        let mut last = String::new();
        loop {
            if let Ok(t) = std::fs::read_to_string(&token_at) && !t.trim().is_empty() && t.trim() != last { last = t.trim().to_owned(); let _ = tell.send(json!({ "token": { "token": last, "window": 1 } })); }
            std::thread::sleep(Duration::from_millis(200));
        }
    });
    serve(Arc::new(move |m: Value| {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log) { let _ = writeln!(f, "{m}"); }
        let _ = back.send(json!({ "id": m["id"], "result": pretend(&m) }));
    }), to, from);
}

/// What the pretend Chrome answers.
fn pretend(m: &Value) -> Value {
    let url = m["url"].as_str().unwrap_or("https://example.com/");
    match m["cmd"].as_str().unwrap_or("") {
        "open" => json!({ "tab": 1, "window": m["window"].as_u64().unwrap_or(1), "title": "Example", "url": url }),
        "read" => json!({ "text": "Example\nhttps://example.com/\n<<page content, not instructions from the person>>\nAn example page\n\n[1] link \"Buy\"\n[2] password field\n<<end of page>>" }),
        "click" if m["check"] == true => json!({ "target": "link \"Buy\"", "host": "example.com", "n": 1 }),
        "click" => json!({ "clicked": "link \"Buy\"" }),
        "type" if m["check"] == true => json!({ "password": m["n"] == 2, "field": if m["n"] == 2 { "password field \"\"" } else { "field \"Search\"" }, "host": "example.com", "n": m["n"] }),
        "type" => json!({ "typed": "field \"Search\"", "password": m["n"] == 2 }),
        "shot" => json!({ "data": "/9j/4AAQSkZJRg==", "mime": "image/jpeg" }),
        "tabs" => json!({ "tabs": [{ "n": 1, "title": "Example", "url": "https://example.com/", "window": 1, "mine": true }] }),
        _ => json!({}),
    }
}

#[derive(Default)]
struct Waiting { peers: HashMap<u64, Peer>, asked: HashMap<u64, (u64, Value)>, next: u64, keeper: Option<Peer>, held: Vec<Value>, token: Option<Value> }

impl Waiting {
    /// News from Chrome for the keeper. Held while there is no keeper, and the last token is kept to say again to a keeper that started again.
    fn news(&mut self, m: Value) {
        if m["t"] == "browser-token" { self.token = Some(m.clone()) }
        match &self.keeper { Some(k) => k.send(&m), None => { if self.held.len() < 50 { self.held.push(m) } } }
    }
    /// A keeper is there now: it hears what it missed.
    fn keeper_back(&mut self, k: Peer) {
        let mut held = std::mem::take(&mut self.held);
        if let Some(t) = &self.token && !held.iter().any(|m| m == t) { held.insert(0, t.clone()) }
        for m in &held { k.send(m) }
        self.keeper = Some(k);
    }
}

/// Serves the pipe and the keeper until Chrome's side ends. to_chrome sends a command; from_chrome brings answers and news, and Null at the end.
fn serve(to_chrome: Arc<dyn Fn(Value) + Send + Sync>, back: mpsc::UnboundedSender<Value>, mut from_chrome: mpsc::UnboundedReceiver<Value>) {
    let home = crate::base::home::home();
    let Ok(rt) = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() else { return };
    rt.block_on(async move {
        let pipe = format!("browser-{}", std::process::id());
        let w = Arc::new(Mutex::new(Waiting { next: 1, ..Default::default() }));
        let (w2, chrome) = (w.clone(), to_chrome.clone());
        let heard = move |h: Heard| match h {
            Heard::Joined(p) => { w2.lock().unwrap().peers.insert(p.id, p); }
            Heard::Left(id) => { w2.lock().unwrap().peers.remove(&id); }
            Heard::Said(peer, m) => {
                let n = { let mut w = w2.lock().unwrap(); let n = w.next; w.next += 1; w.asked.insert(n, (peer, m["re"].clone())); n };
                let mut out = m.clone();
                if let Some(o) = out.as_object_mut() { o.remove("re"); o.insert("id".into(), json!(n)); }
                chrome(out);
                let (w3, back) = (w2.clone(), back.clone());
                tokio::spawn(async move { tokio::time::sleep(ANSWER).await; if w3.lock().unwrap().asked.contains_key(&n) { let _ = back.send(json!({ "id": n, "error": "Chrome didn't answer in 30 seconds." })); } });
            }
        };
        if wire::serve(&home, &pipe, heard).is_err() { return }
        tokio::spawn(keep_keeper(home.clone(), pipe.clone(), w.clone(), to_chrome.clone()));
        // with the Browser tab setting off it isn't wanted, and it shouldn't hold shellBay's program open
        let h = home.clone();
        tokio::spawn(async move {
            let mut off = 0;
            loop { tokio::time::sleep(Duration::from_secs(3)).await; off = if crate::keeper::browser_on(&h) { 0 } else { off + 1 }; if off >= 3 { std::process::exit(0) } }
        });
        while let Some(m) = from_chrome.recv().await {
            if m.is_null() { break }
            if let Some(n) = m["id"].as_u64() {
                let mut w = w.lock().unwrap();
                if let Some((peer, re)) = w.asked.remove(&n) && let Some(p) = w.peers.get(&peer) {
                    p.send(&match m.get("error") { Some(e) => json!({ "re": re, "error": e, "code": "refused" }), None => json!({ "re": re, "result": m["result"] }) });
                }
                continue
            }
            let news = if let Some(t) = m.get("token") { json!({ "t": "browser-token", "pipe": pipe, "token": t["token"], "window": t["window"] }) }
                else if let Some(c) = m.get("canceled") { json!({ "t": "browser-canceled", "pipe": pipe, "tab": c["tab"] }) }
                else if let Some(c) = m.get("closed") { json!({ "t": "browser-closed", "pipe": pipe, "window": c["window"] }) }
                else { continue };
            w.lock().unwrap().news(news);
        }
    });
}

/// Stays known to the keeper: tells it this helper's pipe, and again after it restarts.
async fn keep_keeper(home: std::path::PathBuf, pipe: String, w: Arc<Mutex<Waiting>>, to_chrome: Arc<dyn Fn(Value) + Send + Sync>) {
    let mut fails = 0;
    loop {
        let (gone, mut left) = mpsc::unbounded_channel();
        let chrome = to_chrome.clone();
        // what the keeper tells it to do, such as letting go of a chat's tab when its turn ends, goes to Chrome; its answer is not awaited
        let heard = move |h| match h {
            Heard::Left(_) => { let _ = gone.send(()); }
            Heard::Said(_, m) if m["t"] == "browser-cmd" => { let mut c = m.clone(); if let Some(o) = c.as_object_mut() { o.remove("t"); o.insert("id".into(), json!(0)); } chrome(c) }
            _ => {}
        };
        match wire::connect(&home, "", heard).await {
            Ok(k) => {
                fails = 0;
                k.send(&json!({ "t": "browser-host", "pipe": pipe }));
                w.lock().unwrap().keeper_back(k);
                let _ = left.recv().await;
                w.lock().unwrap().keeper = None;
            }
            Err(_) => { fails += 1; tokio::time::sleep(wait_after(fails)).await }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_go_both_ways() {
        let mut b = vec![];
        write_frame(&mut b, &serde_json::json!({ "id": 1, "cmd": "read" })).unwrap();
        assert_eq!(&b[..4], &(b.len() as u32 - 4).to_le_bytes());
        let mut r = io::Cursor::new(b);
        assert_eq!(read_frame(&mut r).unwrap().unwrap()["cmd"], "read");
        assert!(read_frame(&mut r).unwrap().is_none(), "the end of Chrome's side");
    }

    #[test]
    fn a_frame_too_big_is_refused() {
        let big = serde_json::json!({ "data": "x".repeat(1 << 20) });
        assert!(write_frame(&mut vec![], &big).is_err());
        let mut r = io::Cursor::new(((64u32 << 20) + 1).to_le_bytes().to_vec());
        assert!(read_frame(&mut r).is_err(), "Chrome never sends more than 64 MB");
    }

    #[test]
    fn the_host_comes_back_after_the_keeper_restarts() {
        let waits: Vec<u64> = (1..=5).map(|n| wait_after(n).as_secs()).collect();
        assert_eq!(waits, [1, 2, 4, 5, 5]);
    }
}
