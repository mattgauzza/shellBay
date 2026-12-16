//! The window program's connections to the keeper and to the history.
use crate::base::wire::{Heard, Peer};
use serde_json::{Value, json};
use std::{collections::HashMap, sync::{Mutex, atomic::{AtomicU64, Ordering::Relaxed}}, time::Duration};
use tokio::{sync::{oneshot, watch}, time::timeout};

pub struct Link { peer: watch::Sender<Option<Peer>>, waiting: Mutex<HashMap<u64, oneshot::Sender<Value>>>, count: AtomicU64, lost: &'static str, absent: &'static str }
impl Link {
    pub fn new(absent: &'static str, lost: &'static str) -> Self { Self { peer: watch::Sender::new(None), waiting: Mutex::default(), count: AtomicU64::new(1), lost, absent } }

    /// Takes care of answers, and returns anything else that was said.
    pub fn heard(&self, h: Heard) -> Option<Value> {
        match h {
            Heard::Joined(p) => { self.peer.send_replace(Some(p)); None }
            Heard::Left(_) => { self.peer.send_replace(None); self.waiting.lock().unwrap().clear(); None }
            Heard::Said(_, m) => match m["re"].as_u64() {
                None => Some(m),
                Some(n) => { if let Some(w) = self.waiting.lock().unwrap().remove(&n) { let _ = w.send(m); } None }
            },
        }
    }
    pub fn send(&self, m: &Value) { if let Some(p) = &*self.peer.borrow() { p.send(m) } }
    pub fn connected(&self) -> bool { self.peer.borrow().is_some() }
    pub async fn closed(&self) { let _ = self.peer.subscribe().wait_for(Option::is_none).await; }

    /// Right after the app opens, a click can come before the other side is there, so this waits for it.
    pub async fn ask(&self, what: &str, mut m: Value, wait: Duration) -> Result<Value, Value> {
        let fail = |text: &str| json!({ "message": text, "code": "lost" });
        let mut there = self.peer.subscribe();
        if !matches!(timeout(wait, there.wait_for(Option::is_some)).await, Ok(Ok(_))) { return Err(fail(self.absent)) }
        let (n, (done, answer)) = (self.count.fetch_add(1, Relaxed), oneshot::channel());
        self.waiting.lock().unwrap().insert(n, done);
        m["t"] = what.into();
        m["re"] = n.into();
        self.send(&m);
        if self.peer.borrow().is_none() { self.waiting.lock().unwrap().remove(&n); }
        let mut a = answer.await.map_err(|_| fail(self.lost))?;
        if let Some(e) = a["error"].as_str() { return Err(json!({ "message": e, "code": a["code"] })) }
        Ok(a["result"].take())
    }
}
