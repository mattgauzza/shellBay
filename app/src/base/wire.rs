//! The connection between shellBay's parts: lines of JSON over a pipe that only this user can open, after each side proves it knows the key.
use super::{home::{pipe_name, secret}, text::{hex, random, unhex}};
use hmac::{Hmac, KeyInit, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use std::{io, path::Path, sync::{Arc, atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed}}, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader}, net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions}, sync::mpsc, time::timeout};

pub const PROTOCOL: i64 = 1;
const HELLO: Duration = Duration::from_secs(2);
const HELLO_MAX: u64 = 4096;
const MESSAGE_MAX: u64 = 64 << 20;
const BUSY: i32 = 231;

/// The other side. Dropping every copy closes the connection.
#[derive(Clone)]
pub struct Peer { pub id: u64, to: mpsc::UnboundedSender<String>, waiting: Arc<AtomicUsize> }
impl Peer {
    pub fn send(&self, m: &Value) { self.send_text(m.to_string()) }
    pub fn send_text(&self, mut text: String) {
        text.push('\n');
        self.waiting.fetch_add(text.len(), Relaxed);
        let _ = self.to.send(text);
    }
    /// Bytes given to send() that the other side has not taken yet.
    pub fn backlog(&self) -> usize { self.waiting.load(Relaxed) }
}
pub enum Heard { Joined(Peer), Said(u64, Value), Left(u64) }

#[derive(Debug, PartialEq)]
pub enum Fault { Absent, Version, Auth(String) }

/// Proves the key is known without sending it. The role stops one side's proof being replayed as the other's.
fn mac(key: &[u8], role: &str, keeper_asks: &str, app_asks: &str) -> Hmac<Sha256> {
    let mut m = Hmac::<Sha256>::new_from_slice(key).expect("any length is fine");
    m.update(format!("shellbay {role} {keeper_asks} {app_asks}").as_bytes());
    m
}
fn prove(key: &[u8], role: &str, k: &str, a: &str) -> String { hex(&mac(key, role, k, a).finalize().into_bytes()) }
fn proved(given: &Value, key: &[u8], role: &str, k: &str, a: &str) -> bool { given.as_str().and_then(unhex).is_some_and(|p| mac(key, role, k, a).verify_slice(&p).is_ok()) }
fn challenge(m: &Value) -> Option<&str> { m["challenge"].as_str().filter(|c| c.len() == 64 && unhex(c).is_some()) }

async fn line(r: &mut (impl AsyncBufReadExt + Unpin), max: u64) -> io::Result<Option<Vec<u8>>> {
    let mut b = vec![];
    r.take(max).read_until(b'\n', &mut b).await?;
    if b.pop_if(|c| *c == b'\n').is_none() { return if b.len() as u64 >= max { Err(io::Error::other("too long")) } else { Ok(None) } }
    Ok(Some(b))
}
async fn hello(r: &mut (impl AsyncBufReadExt + Unpin)) -> io::Result<Value> {
    let b = line(r, HELLO_MAX).await?.ok_or(io::ErrorKind::UnexpectedEof)?;
    Ok(serde_json::from_slice(&b)?)
}

fn carry<R: AsyncRead + Unpin + Send + 'static, W: AsyncWrite + Unpin + Send + 'static>(mut read: BufReader<R>, mut write: W, hear: impl Fn(Heard) + Send + 'static) -> Peer {
    static COUNT: AtomicU64 = AtomicU64::new(1);
    let (to, mut out) = mpsc::unbounded_channel::<String>();
    let peer = Peer { id: COUNT.fetch_add(1, Relaxed), to, waiting: Arc::default() };
    let (id, waiting) = (peer.id, peer.waiting.clone());
    hear(Heard::Joined(peer.clone()));
    let reader = tokio::spawn(async move {
        while let Ok(Some(b)) = line(&mut read, MESSAGE_MAX).await { if let Ok(m) = serde_json::from_slice(&b) { hear(Heard::Said(id, m)) } }
        hear(Heard::Left(id));
    });
    tokio::spawn(async move {
        while let Some(text) = out.recv().await {
            if write.write_all(text.as_bytes()).await.is_err() { break }
            waiting.fetch_sub(text.len(), Relaxed);
        }
        let _ = write.flush().await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        reader.abort();
    });
    peer
}

fn listener(name: &str, first: bool) -> io::Result<NamedPipeServer> { ServerOptions::new().first_pipe_instance(first).reject_remote_clients(true).create(name) }

/// Answers on the pipe. Its name is also the lock: a second server fails at once.
pub fn serve(home: &Path, name: &str, hear: impl Fn(Heard) + Clone + Send + Sync + 'static) -> io::Result<()> {
    let (key, pipe) = (Arc::new(secret(home)?), pipe_name(home, name));
    let mut next = listener(&pipe, true)?;
    tokio::spawn(async move {
        loop {
            let joined = next.connect().await;
            let this = std::mem::replace(&mut next, loop {
                match listener(&pipe, false) { Ok(n) => break n, Err(_) => tokio::time::sleep(Duration::from_millis(100)).await }
            });
            if joined.is_err() { continue }
            let (key, hear) = (key.clone(), hear.clone());
            tokio::spawn(async move {
                let (read, mut write) = tokio::io::split(this);
                let mut read = BufReader::new(read);
                let known = timeout(HELLO, async {
                    let mine = hex(&random(32));
                    write.write_all(format!("{}\n", json!({ "v": PROTOCOL, "challenge": mine })).as_bytes()).await?;
                    let m = hello(&mut read).await?;
                    let theirs = challenge(&m).filter(|c| m["v"] == PROTOCOL && proved(&m["proof"], &key, "app", &mine, c)).ok_or(io::ErrorKind::PermissionDenied)?;
                    write.write_all(format!("{}\n", json!({ "proof": prove(&key, "keeper", &mine, theirs) })).as_bytes()).await
                }).await;
                if matches!(known, Ok(Ok(()))) { carry(read, write, move |h| hear(h)); }
            });
        }
    });
    Ok(())
}

/// Connects to a part that answers.
pub async fn connect(home: &Path, name: &str, hear: impl Fn(Heard) + Send + 'static) -> Result<Peer, Fault> {
    let odd = |e: io::Error| Fault::Auth(e.to_string());
    let key = secret(home).map_err(odd)?;
    let pipe = pipe_name(home, name);
    let mut tries = 0;
    let client = loop {
        match ClientOptions::new().open(&pipe) {
            Ok(c) => break c,
            Err(e) if e.raw_os_error() == Some(BUSY) && tries < 40 => { tries += 1; tokio::time::sleep(Duration::from_millis(25)).await }
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(Fault::Absent),
            Err(e) => return Err(odd(e)),
        }
    };
    let (read, mut write) = tokio::io::split(client);
    let mut read = BufReader::new(read);
    let stranger = || Fault::Auth("That is not a shellBay keeper".into());
    timeout(HELLO, async {
        let m = hello(&mut read).await.map_err(odd)?;
        let theirs = challenge(&m).ok_or_else(stranger)?;
        if m["v"] != PROTOCOL { return Err(Fault::Version) }
        let mine = hex(&random(32));
        write.write_all(format!("{}\n", json!({ "v": PROTOCOL, "challenge": mine, "proof": prove(&key, "app", theirs, &mine) })).as_bytes()).await.map_err(odd)?;
        if proved(&hello(&mut read).await.map_err(odd)?["proof"], &key, "keeper", theirs, &mine) { Ok(()) } else { Err(stranger()) }
    }).await.map_err(|_| Fault::Auth("The keeper did not answer".into()))??;
    Ok(carry(read, write, hear))
}
