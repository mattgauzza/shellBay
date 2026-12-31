//! One interactive authorization for the local Empirical vocabulary worker.
//! No OAuth credentials are sent to the webview or retained by shellBay.
use crate::base::{home::write_whole, text::hex};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Url, blocking::Client};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tiny_http::{Response, Server};

#[cfg(test)]
const ORIGIN: &str = "https://empirical.gauzza.com";
const CLIENT: &str = "empirical-cli-mcp";
const WORKER_SHA: &str = "d868efdc735e2b5691010f863858eb25e1e4c91371e295bd3eec380c4bbe30f1";
const RUNTIME_URL: &str = "https://nodejs.org/dist/v24.24.0/win-x64/node.exe";
const RUNTIME_SHA: &str = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e";
type Outcome<T> = Result<T, &'static str>;
fn folder(home: &Path) -> PathBuf {
    home.join("empirical-runtime")
}
fn system_node() -> Option<PathBuf> {
    let p = PathBuf::from(std::env::var_os("ProgramFiles")?).join("nodejs/node.exe");
    p.is_file().then_some(p)
}
fn verified(bytes: &[u8], hash: &str) -> bool {
    hex(&Sha256::digest(bytes)) == hash
}
pub fn paths(home: &Path) -> Option<(PathBuf, PathBuf)> {
    let dir = folder(home);
    let script = dir.join("aal.js");
    if script.is_file() && fs::read(&script).is_ok_and(|b| verified(&b, WORKER_SHA)) {
        let node = system_node().unwrap_or_else(|| dir.join("node.exe"));
        if node.is_file() {
            return Some((node, script));
        }
    }
    None
}
fn random() -> Outcome<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "Could not start sign-in.")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
fn login_url(redirect: &str, state: &str, verifier: &str) -> Url {
    let mut u = Url::parse("https://empirical.gauzza.com/oauth/authorize/login").unwrap();
    u.query_pairs_mut().extend_pairs([
        ("client_id", CLIENT),
        ("response_type", "code"),
        ("scope", "memory:read"),
        ("redirect_uri", redirect),
        ("state", state),
        ("code_challenge_method", "S256"),
        (
            "code_challenge",
            &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
        ),
    ]);
    u
}
fn open(url: &Url) -> bool {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let wide = |v: &str| v.encode_utf16().chain([0]).collect::<Vec<_>>();
    unsafe {
        ShellExecuteW(
            null_mut(),
            wide("open").as_ptr(),
            wide(url.as_str()).as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        ) as isize
            > 32
    }
}
fn callback(path: &str, state: &str) -> Option<Outcome<String>> {
    if !path.starts_with("/callback?") {
        return None;
    }
    let u = Url::parse(&format!("http://127.0.0.1{path}")).ok()?;
    let param = |k: &str| {
        let mut values = u.query_pairs().filter(|(key, _)| key == k);
        let v = values.next()?.1.into_owned();
        (values.next().is_none() && !v.is_empty()).then_some(v)
    };
    if param("state")?.as_str() != state {
        return None;
    }
    if param("error").is_some() {
        return Some(Err("Empirical sign-in was declined."));
    }
    Some(Ok(param("code")?))
}
fn authorize(
    client: &Client,
    cancel: &AtomicBool,
    launch: impl FnOnce(&Url) -> bool,
    endpoint: &str,
) -> Outcome<String> {
    let server =
        Server::http("127.0.0.1:0").map_err(|_| "Could not listen for Empirical sign-in.")?;
    let address = server
        .server_addr()
        .to_ip()
        .ok_or("Could not open the sign-in callback.")?;
    let redirect = format!("http://{address}/callback");
    let (state, verifier) = (random()?, random()?);
    if cancel.load(Ordering::Acquire) {
        return Err("Cancelled");
    }
    if !launch(&login_url(&redirect, &state, &verifier)) {
        return Err("Could not open your browser. Check your default browser and retry.");
    }
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(300) && !cancel.load(Ordering::Acquire) {
        let Some(request) = server
            .recv_timeout(Duration::from_millis(200))
            .map_err(|_| "Sign-in interrupted.")?
        else {
            continue;
        };
        let result = if request.method() == &tiny_http::Method::Get {
            callback(request.url(), &state)
        } else {
            None
        };
        let Some(code) = result else {
            let _ = request.respond(Response::empty(400));
            continue;
        };
        let _ = request.respond(Response::from_string(
            "Return to shellBay to check your Empirical connection. You can close this tab.",
        ));
        let code = code?;
        let fail = "Empirical could not verify sign-in. Please retry.";
        let mut data = vec![];
        client
            .post(endpoint)
            .form(&[
                ("grant_type", "authorization_code"),
                ("client_id", CLIENT),
                ("code", &code),
                ("code_verifier", &verifier),
                ("redirect_uri", &redirect),
            ])
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|_| fail)?
            .take(65536)
            .read_to_end(&mut data)
            .map_err(|_| fail)?;
        let token: Value = serde_json::from_slice(&data).map_err(|_| fail)?;
        return token["access_token"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or(fail);
    }
    Err("Sign-in timed out. Please retry.")
}

fn download(
    request: reqwest::blocking::RequestBuilder,
    cancel: &AtomicBool,
    limit: u64,
    why: &'static str,
) -> Outcome<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut response = request
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| why)?
        .take(limit + 1);
    let mut buf = [0; 32768];
    loop {
        if cancel.load(Ordering::Acquire) {
            return Err("Cancelled");
        }
        let count = response.read(&mut buf).map_err(|_| why)?;
        if count == 0 {
            break;
        }
        bytes.extend_from_slice(&buf[..count]);
        if bytes.len() as u64 > limit {
            return Err(why);
        }
    }
    Ok(bytes)
}
fn normalize(bytes: Vec<u8>) -> Option<String> {
    let js = String::from_utf8(bytes).ok()?.replace("\r\n", "\n");
    verified(js.as_bytes(), WORKER_SHA).then_some(js)
}

const API: &str = "https://empirical.gauzza.com/api/v1/billing/aal";
const LEASE: Duration = Duration::from_secs(15 * 60);
const RETRY: Duration = Duration::from_secs(60);
const OFFLINE: &str = "Could not verify your Empirical plan. Check your connection and retry.";
const EXPIRED: &str = "Empirical sign-in expired. Reconnect to check your plan.";
const UPGRADE: &str = "Learning and shortcut tools require Empirical Starter or higher. Basic compression remains free.";

#[derive(Default)]
struct Step {
    busy: bool,
    message: &'static str,
    failed: bool,
    until: Option<Instant>,
    retry: Option<Instant>,
    upgrade: bool,
}
impl Step {
    fn ready(&self) -> bool {
        self.until.is_some_and(|t| Instant::now() < t)
    }
    fn finish(&mut self, result: Outcome<bool>, cancelled: bool) {
        self.busy = false;
        self.failed = false;
        let now = Instant::now();
        self.retry = Some(now + RETRY);
        match result {
            _ if cancelled => self.message = "Setup cancelled.",
            Ok(true) => {
                self.until = Some(now + LEASE);
                self.retry = Some(now + LEASE - Duration::from_secs(120));
                self.message = "Connected.";
                self.upgrade = false;
            }
            Ok(false) => {
                self.until = None;
                self.message = UPGRADE;
                self.upgrade = true;
            }
            Err(e) => {
                self.message = e;
                self.failed = true;
                if e != OFFLINE {
                    self.until = None;
                    self.upgrade = false;
                }
            }
        }
    }
}
#[derive(Default)]
pub struct Setup {
    step: Arc<Mutex<Step>>,
    cancel: Arc<AtomicBool>,
}
fn device_file(dir: &Path) -> PathBuf {
    dir.join("device.bin")
}
pub fn pricing() {
    let _ = open(&Url::parse("https://empirical.gauzza.com/pricing").unwrap());
}
impl Setup {
    pub fn status(&self, home: &Path) -> Value {
        let st = self.step.lock().unwrap();
        json!({"ready":st.ready(),"busy":st.busy,"message":st.message,"failed":st.failed,
          "upgrade":st.upgrade,"linked":device_file(&folder(home)).is_file()})
    }
    pub fn ready(&self) -> bool {
        self.step.lock().unwrap().ready()
    }
    pub fn stop(&self) {
        self.cancel.store(true, Ordering::Release)
    }
    pub fn disconnect(&mut self, home: &Path) -> Outcome<()> {
        let mut st = self.step.lock().unwrap();
        if st.busy {
            return Err("Cancel setup first.");
        }
        let file = device_file(&folder(home));
        let device = read_device(&file);
        if file.exists() {
            fs::remove_file(&file).map_err(|_| "Could not remove the saved connection.")?;
        }
        *st = Step::default();
        if let Some(token) = device {
            std::thread::spawn(move || {
                if let Ok(c) = client() {
                    let _ = c.delete(format!("{API}/access")).bearer_auth(token).send();
                }
            });
        }
        Ok(())
    }
    pub fn start(&mut self, home: &Path, interactive: bool) {
        let mut st = self.step.lock().unwrap();
        if st.busy {
            return;
        }
        let dir = folder(home);
        if !interactive
            && (st.retry.is_some_and(|t| Instant::now() < t) || !device_file(&dir).is_file())
        {
            return;
        }
        st.busy = true;
        st.message = "Checking your Empirical plan…";
        st.failed = false;
        drop(st);
        self.cancel = Arc::new(AtomicBool::new(false));
        let (step, cancel) = (self.step.clone(), self.cancel.clone());
        std::thread::spawn(move || {
            let result = std::panic::catch_unwind(|| setup(&dir, &step, &cancel, interactive))
                .unwrap_or(Err("Empirical setup was interrupted. Please retry."));
            let mut st = step.lock().unwrap();
            st.finish(result, cancel.load(Ordering::Acquire));
        });
    }
}

fn read_device(file: &Path) -> Option<String> {
    let raw = crate::base::win::unseal(&fs::read(file).ok()?)?;
    String::from_utf8(raw)
        .ok()
        .filter(|t| t.starts_with("aal_") && t.len() == 47)
}
fn client() -> Outcome<Client> {
    client_builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| OFFLINE)
}
fn grant(request: reqwest::blocking::RequestBuilder) -> Outcome<(bool, Value)> {
    let r = request
        .timeout(Duration::from_secs(15))
        .send()
        .map_err(|_| OFFLINE)?;
    match r.status().as_u16() {
        200 => {}
        401 | 403 => return Err(EXPIRED),
        _ => return Err(OFFLINE),
    }
    let body: Value = serde_json::from_reader(r.take(8192)).map_err(|_| OFFLINE)?;
    Ok((body["allowed"].as_bool().ok_or(OFFLINE)?, body))
}
fn client_builder() -> reqwest::blocking::ClientBuilder {
    // The keeper runs separately from the updater, which configures TLS in the window.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    Client::builder()
}

fn setup(dir: &Path, step: &Mutex<Step>, cancel: &AtomicBool, interactive: bool) -> Outcome<bool> {
    let progress = |msg: &'static str| -> Outcome<()> {
        if cancel.load(Ordering::Acquire) {
            return Err("Cancelled");
        }
        step.lock().unwrap().message = msg;
        Ok(())
    };
    // Only the dedicated debug window-test build can talk to the loopback fixture.
    // It never uses a real OAuth or device token, and never runs in a real home.
    #[cfg(all(debug_assertions, feature = "aal-fixture"))]
    if let Some(port) = std::env::var("SHELLBAY_AAL_FIXTURE_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        && dir.parent().is_some_and(|h| {
            h.parent() == Some(std::env::temp_dir().as_path())
                && h.file_name()
                    .is_some_and(|f| f.to_string_lossy().starts_with("shellbay-test-"))
        })
    {
        let fixture = client_builder().no_proxy().build().map_err(|_| OFFLINE)?;
        let api = format!("http://127.0.0.1:{port}");
        let (allowed, _) = grant(fixture.get(format!("{api}/access")))?;
        return install(dir, &fixture, &api, "fixture", allowed, cancel, progress);
    }
    let client = client()?;
    let file = device_file(dir);
    let error = "Could not save the Empirical connection on this PC.";
    let (allowed, token) = if let Some(device) = read_device(&file) {
        match grant(client.get(format!("{API}/access")).bearer_auth(&device)) {
            Ok((allowed, _)) => (allowed, device),
            Err(e) => {
                if e == EXPIRED {
                    let _ = fs::remove_file(&file);
                }
                return Err(e);
            }
        }
    } else {
        if !interactive {
            return Err(EXPIRED);
        }
        progress("Sign in or create an Empirical account in your browser…")?;
        let oauth = authorize(
            &client,
            cancel,
            open,
            "https://empirical.gauzza.com/oauth/token",
        )?;
        progress("Checking your Empirical plan…")?;
        let (allowed, response) = grant(client.post(format!("{API}/connect")).bearer_auth(oauth))?;
        let token = response["device"]
            .as_str()
            .filter(|s| s.starts_with("aal_") && s.len() == 47)
            .ok_or(OFFLINE)?;
        let sealed = crate::base::win::seal(token.as_bytes()).ok_or(error)?;
        progress("Saving the Empirical connection…")?;
        fs::create_dir_all(dir).map_err(|_| error)?;
        write_whole(&file, sealed).map_err(|_| error)?;
        (allowed, token.to_string())
    };
    install(dir, &client, API, &token, allowed, cancel, progress)
}
fn install(
    dir: &Path,
    client: &Client,
    api: &str,
    token: &str,
    allowed: bool,
    cancel: &AtomicBool,
    progress: impl Fn(&'static str) -> Outcome<()>,
) -> Outcome<bool> {
    if !allowed {
        return Ok(false);
    }
    let error = "Could not install the Empirical worker.";
    fs::create_dir_all(dir).map_err(|_| error)?;
    if dir.parent().and_then(paths).is_some() {
        return Ok(true);
    }
    progress("Installing the local Empirical worker…")?;
    let worker = normalize(download(
        client.get(format!("{api}/worker")).bearer_auth(token),
        cancel,
        512000,
        "Empirical AAL download unavailable. Check your connection or plan.",
    )?)
    .ok_or("The Empirical worker did not pass verification.")?;
    if system_node().is_none() {
        progress("Installing a private Node.js runtime…")?;
        let bytes = download(
            client.get(RUNTIME_URL),
            cancel,
            160_000_000,
            "Node.js download failed. Check your connection and retry.",
        )?;
        if !verified(&bytes, RUNTIME_SHA) {
            return Err("Node.js did not pass verification.");
        }
        progress("Saving the verified runtime…")?;
        write_whole(&dir.join("node.exe"), bytes).map_err(|_| error)?;
    }
    progress("Finishing setup…")?;
    write_whole(&dir.join("aal.js"), worker).map_err(|_| error)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    #[test]
    fn device_is_protected_and_a_corrupt_device_can_be_replaced() {
        let dir = std::env::temp_dir().join(format!("shellbay-aal-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = device_file(&dir);
        let token = format!("aal_{}", random().unwrap());
        let sealed = crate::base::win::seal(token.as_bytes()).unwrap();
        assert!(
            !sealed
                .windows(token.len())
                .any(|part| part == token.as_bytes())
        );
        write_whole(&path, sealed).unwrap();
        assert_eq!(read_device(&path).as_deref(), Some(token.as_str()));
        write_whole(&path, b"bad data").unwrap();
        assert!(read_device(&path).is_none());
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn paid_access_expires_and_never_survives_an_explicit_downgrade() {
        let mut step = Step::default();
        assert!(!step.ready());
        step.finish(Ok(true), false);
        assert!(step.ready());
        let deadline = step.until;
        step.finish(Err(OFFLINE), false);
        assert!(step.ready());
        assert_eq!(deadline, step.until);
        step.until = Some(Instant::now());
        assert!(!step.ready());
        step.finish(Ok(true), false);
        step.finish(Ok(false), false);
        assert!(step.upgrade && !step.ready());
        step.finish(Ok(true), false);
        assert!(step.ready() && !step.upgrade);
        step.finish(Err(EXPIRED), false);
        assert!(!step.ready());
        step.finish(Ok(true), true);
        assert!(!step.ready());
    }

    #[test]
    fn ignores_unrelated_callbacks_and_detects_denial() {
        for bad in [
            "/favicon.ico",
            "/callback?state=wrong&code=test",
            "/callback?state=ok&code=a&code=b",
            "/callback?state=ok&state=ok&code=test",
            "/other?code=test&state=ok",
        ] {
            assert!(callback(bad, "ok").is_none());
        }
        assert!(
            callback("/callback?error=access_denied&state=ok", "ok")
                .unwrap()
                .is_err()
        );
        assert_eq!(
            callback("/callback?state=ok&code=test%2Bcode", "ok"),
            Some(Ok("test+code".into()))
        );
        assert!(normalize(b"not the expected worker".to_vec()).is_none());
        assert!(client_builder().https_only(true).build().is_ok());
    }

    #[test]
    fn local_sign_in_uses_the_same_redirect_and_pkce_and_exposes_no_token() {
        let service = Server::http("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/oauth/token", service.server_addr());
        let client = client_builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let browser = client.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let result = authorize(
            &client,
            &AtomicBool::new(false),
            move |u| {
                assert_eq!(u.origin().ascii_serialization(), ORIGIN);
                let param = |name: &str| {
                    u.query_pairs()
                        .find(|(k, _)| k == name)
                        .unwrap()
                        .1
                        .into_owned()
                };
                let redirect = param("redirect_uri");
                let state = param("state");
                let challenge = param("code_challenge");
                assert_eq!(param("code_challenge_method"), "S256");
                assert_eq!(param("scope"), "memory:read");
                assert!(redirect.starts_with("http://127.0.0.1:"));
                std::thread::spawn(move || {
                    browser
                        .get(format!("{redirect}?code=test&state={state}"))
                        .send()
                        .unwrap()
                        .error_for_status()
                        .unwrap();
                    let mut req = service
                        .recv_timeout(Duration::from_secs(5))
                        .unwrap()
                        .unwrap();
                    let mut body = String::new();
                    req.as_reader().read_to_string(&mut body).unwrap();
                    let form = Url::parse(&format!("http://localhost/?{body}")).unwrap();
                    let value = |key: &str| {
                        form.query_pairs()
                            .find(|(k, _)| k == key)
                            .unwrap()
                            .1
                            .into_owned()
                    };
                    assert_eq!(value("redirect_uri"), redirect);
                    assert_eq!(value("code"), "test");
                    assert_eq!(
                        URL_SAFE_NO_PAD.encode(Sha256::digest(value("code_verifier").as_bytes())),
                        challenge
                    );
                    req.respond(Response::from_string(r#"{"access_token":"test-token"}"#))
                        .unwrap();
                    tx.send(()).unwrap();
                });
                true
            },
            &endpoint,
        );
        assert_eq!(result, Ok("test-token".into()));
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            !Setup::default()
                .status(Path::new("."))
                .to_string()
                .contains("test-token")
        );
    }
    #[test]
    fn setup_cancels_before_browser_and_handles_open_failure() {
        let client = client_builder().no_proxy().build().unwrap();
        assert!(authorize(&client, &AtomicBool::new(false), |_| false, "").is_err());
        assert!(authorize(&client, &AtomicBool::new(true), |_| panic!("cancelled"), "").is_err());
    }
}
