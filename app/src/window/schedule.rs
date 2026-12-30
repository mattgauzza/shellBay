//! Agent tasks at set times. Windows keeps the time, so they run after a restart too. It starts this program, which asks the keeper for a session like any other.
//! Scripts that other programs put in Windows' own schedule are listed as well. They are only changed when the person asks for it.
use super::outside::as_typed;
use crate::{base::{home::{home, write_whole}, now, start::{ensure_keeper, installed}, text::clean_line, wire::Heard}, re};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{env, fs, path::{Path, PathBuf}, time::Duration};
use windows::{Win32::{Foundation::VARIANT_BOOL, System::{Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx}, TaskScheduler::*, Variant::VARIANT}}, core::BSTR};

const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const RUNS: usize = 20;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Every { Once, Days, Hour }
/// Something to do, and when.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    id: String, title: String, command: String, #[serde(default)] account: Option<String>, cwd: String,
    /// What an agent is asked to do.
    #[serde(default)] prompt: String,
    every: Every,
    /// 0 is Sunday.
    #[serde(default)] days: Vec<u8>,
    /// The first day and the time, both as this PC's clock has them.
    from: String, time: String,
    #[serde(default)] wake: bool,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Run { at: i64, session: Option<String>, /** Why it did not start. */ #[serde(default)] note: String }

fn file() -> PathBuf { home().join("schedule.json") }
fn runs_file(id: &str) -> PathBuf { home().join("scheduled").join(format!("{id}.json")) }
fn read<T: serde::de::DeserializeOwned>(f: &Path) -> Vec<T> { fs::read_to_string(f).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default() }
fn keep<T: Serialize>(f: &Path, all: &[T]) -> Result<(), String> { if let Some(d) = f.parent() { let _ = fs::create_dir_all(d); } write_whole(f, serde_json::to_string_pretty(all).unwrap_or_default()).map_err(|e| format!("It could not be saved: {e}")) }

/// Where shellBay's own are kept in Windows' schedule. SHELLBAY_TASKS is for the tests.
fn own_folder() -> String { format!("\\{}", env::var("SHELLBAY_TASKS").unwrap_or_else(|_| "shellBay".into())) }
fn escaped(t: &str) -> String { t.chars().filter(|c| !c.is_control()).collect::<String>().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }
fn unescaped(t: &str) -> String { t.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&") }

/// Only what Windows can use, because it goes into its settings.
fn checked(t: &Task) -> Result<(), String> {
    let no = |text: &str| Err(text.to_owned());
    if uuid::Uuid::parse_str(&t.id).is_err() { return no("That task has no valid ID") }
    if !Path::new(&t.cwd).is_absolute() || !Path::new(&t.cwd).is_dir() { return no("That folder does not exist") }
    if t.command.trim().is_empty() { return no("Type the command to run") }
    if crate::keeper::agent_of(&t.command).chats() && t.prompt.trim().is_empty() { return no("Say what it should do") }
    if t.title.trim().is_empty() { return no("Give it a name") }
    if t.prompt.len() > 6000 { return no("That is too long. Put it in a file in the project and ask the agent to read it.") }
    if !re!(r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$").is_match(&t.from).unwrap_or(false) || !re!(r"^([01]\d|2[0-3]):[0-5]\d$").is_match(&t.time).unwrap_or(false) { return no("Choose a day and a time") }
    if t.every == Every::Days && (t.days.is_empty() || t.days.iter().any(|d| *d > 6)) { return no("Choose at least one day") }
    Ok(())
}
fn xml(t: &Task, exe: &str) -> String {
    let start = format!("<StartBoundary>{}T{}:00</StartBoundary><Enabled>true</Enabled>", t.from, t.time);
    let trigger = match t.every {
        Every::Once => format!("<TimeTrigger>{start}</TimeTrigger>"),
        Every::Hour => format!("<TimeTrigger><Repetition><Interval>PT1H</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>{start}</TimeTrigger>"),
        Every::Days => format!("<CalendarTrigger>{start}<ScheduleByWeek><DaysOfWeek>{}</DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek></CalendarTrigger>", (0..7).filter(|d| t.days.contains(d)).map(|d| format!("<{}/>", DAYS[d as usize])).collect::<String>()),
    };
    // a missed time is made up for. Without the priority, everything it starts would run slower than usual
    format!(r#"<?xml version="1.0" encoding="UTF-16"?><Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Description>{}</Description></RegistrationInfo><Triggers>{trigger}</Triggers><Principals><Principal id="me"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable><WakeToRun>{}</WakeToRun><ExecutionTimeLimit>PT10M</ExecutionTimeLimit><Priority>5</Priority></Settings><Actions Context="me"><Exec><Command>{}</Command><Arguments>--scheduled {}</Arguments></Exec></Actions></Task>"#, escaped(&format!("{}, from shellBay", t.title)), t.wake, escaped(exe), t.id)
}

type Of<T> = windows::core::Result<T>;
fn said(e: windows::core::Error) -> String { format!("Windows did not accept it: {}", e.message()) }
fn service() -> Of<ITaskService> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let (s, no): (ITaskService, _) = (CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?, VARIANT::default());
        s.Connect(&no, &no, &no, &no)?;
        Ok(s)
    }
}
fn own(s: &ITaskService, make: bool) -> Of<ITaskFolder> {
    let name = BSTR::from(own_folder());
    unsafe { s.GetFolder(&name).or_else(|e| if make { s.GetFolder(&"\\".into())?.CreateFolder(&name, &VARIANT::default()) } else { Err(e) }) }
}
fn find(path: &str) -> Of<IRegisteredTask> { unsafe { service()?.GetFolder(&"\\".into())?.GetTask(&path.into()) } }

/// Windows' days since 1899, as this PC's clock has them. The first years stand for never.
fn local(date: f64) -> Option<String> {
    if date < 37_000.0 { return None }
    let seconds = (date * 86_400.0).round() as i64;
    let (days, s) = (seconds.div_euclid(86_400) - 25_569, seconds.rem_euclid(86_400));
    // days since 1970 as a date
    let z = days + 719_468;
    let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    Some(format!("{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}", yoe + era * 400 + i64::from(m <= 2), s / 3600, s / 60 % 60, s % 60))
}

#[derive(Serialize, Default, Debug)]
pub struct Own { #[serde(flatten)] task: Option<Task>, /** None when it is no longer in Windows' schedule. */ on: Option<bool>, next: Option<String>, runs: Vec<Run> }
#[derive(Serialize, Default, Debug)]
pub struct Other { path: String, name: String, runs: String, folder: String, /** An agent it starts, as far as its command or script says. */ agent: Option<&'static str>, when: String, time: Option<String>, on: bool, busy: bool, next: Option<String>, last: Option<String>, /** What it ended with. */ code: Option<i32> }
#[derive(Serialize, Default, Debug)]
pub struct All { own: Vec<Own>, others: Vec<Other> }

fn part(xml: &str, name: &str) -> Option<String> { let (_, r) = xml.split_once(&format!("<{name}>"))?; Some(unescaped(r.split_once(&format!("</{name}>"))?.0.trim())) }
/// When a task runs, in words, with the time apart.
fn when(xml: &str) -> (String, Option<String>) {
    let all: Vec<_> = re!(r"(?s)<(\w+)Trigger\b[^>]*(?:/>|>.*?</\1Trigger>)").find_iter(xml).flatten().map(|m| m.as_str()).collect();
    let Some(&t) = all.first() else { return ("Only when started by hand".into(), None) };
    let time = re!(r"<StartBoundary>[^<T]*T(\d\d:\d\d)").captures(t).ok().flatten().map(|m| m[1].to_owned());
    let number = |n: &str| part(t, n).and_then(|v| v.parse::<u32>().ok()).unwrap_or(1);
    let span = re!(r"<Interval>P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?").captures(t).ok().flatten().and_then(|m| [(1, "day"), (2, "hour"), (3, "minute")].iter().find_map(|(i, u)| Some((m.get(*i)?.as_str().parse::<u32>().ok()?, *u))));
    let every = |n: u32, u: &str| if n == 1 { format!("Every {u}") } else { format!("Every {n} {u}s") };
    let (words, time) = if t.starts_with("<Logon") { ("When you sign in".into(), None) } else if t.starts_with("<Boot") { ("When Windows starts".into(), None) }
        else if let Some((n, u)) = span { (every(n, u), None) }
        else if t.starts_with("<Time") { ("Once".into(), time) }
        else if t.contains("<ScheduleByDay>") { (every(number("DaysInterval"), "day"), time) }
        else if t.contains("<ScheduleByWeek>") {
            let on: Vec<_> = DAYS.iter().filter(|d| t.contains(&format!("<{d}"))).copied().collect();
            let days = match on.as_slice() { a if a.len() == 7 => "Every day".into(), ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"] => "Weekdays".into(), [one] => format!("Every {one}"), a => a.iter().map(|d| &d[..3]).collect::<Vec<_>>().join(", ") };
            (if number("WeeksInterval") > 1 { format!("{days}, every {} weeks", number("WeeksInterval")) } else { days }, time)
        }
        else if t.contains("<ScheduleByMonth") { ("Every month".into(), time) } else { ("When something happens in Windows".into(), None) };
    (words, time)
}
/// A script or a command line program, rather than a part of some app.
fn script(command: &str) -> bool {
    let name = command.trim_matches('"').rsplit(['\\', '/']).next().unwrap_or("").to_lowercase();
    re!(r"^(powershell|pwsh|cmd|bash|sh|wsl|python\w*|py|node|npm|npx|bun|deno|uv|wscript|cscript|claude|codex|copilot)(\.(exe|cmd|ps1))?$|\.(cmd|bat|ps1|py|sh|js|mjs|ts|vbs)$").is_match(&name).unwrap_or(false)
}
/// The agent that a command starts, or that the script it names starts.
fn agent_in(command: &str, folder: &str) -> Option<&'static str> {
    let named = |t: &str| re!(r"(?im)(?:^|[\s\\/\x22'&;|(])(claude|codex|copilot)(?:\.(?:cmd|exe|ps1))?(?=[\s\x22');|&]|$)").captures(t).ok().flatten().map(|m| m[1].to_lowercase());
    let found = named(command).or_else(|| re!(r#"(?i)"([^"]+\.(?:cmd|bat|ps1|sh|py|js|mjs|ts))"|'([^']+\.(?:cmd|bat|ps1|sh|py|js|mjs|ts))'|([^\s"']+\.(?:cmd|bat|ps1|sh|py|js|mjs|ts))(?=\s|"|'|$)"#).captures_iter(command).flatten().find_map(|m| {
        let f = Path::new(folder).join((1..4).find_map(|i| m.get(i))?.as_str());
        // one on a network could keep the page waiting
        if f.to_string_lossy().starts_with(r"\\") || !fs::metadata(&f).is_ok_and(|m| m.is_file() && m.len() < 512 << 10) { return None }
        let text = String::from_utf8_lossy(&fs::read(f).ok()?).lines().filter(|l| !re!(r"(?i)^\s*(#|//|rem\b|::)").is_match(l).unwrap_or(false)).collect::<Vec<_>>().join("\n");
        named(&text)
    }))?;
    ["claude", "codex", "copilot"].into_iter().find(|a| *a == found)
}

pub fn list() -> Result<All, String> {
    let s = service().map_err(said)?;
    let mut out = All::default();
    let own = own(&s, false).ok();
    for t in read::<Task>(&file()) {
        let there = own.as_ref().and_then(|f| unsafe { f.GetTask(&t.id.as_str().into()) }.ok());
        let on = there.as_ref().and_then(|x| unsafe { x.Enabled() }.ok()).map(|b| b.as_bool());
        out.own.push(Own { on, next: there.as_ref().filter(|_| on == Some(true)).and_then(|x| local(unsafe { x.NextRunTime() }.ok()?)), runs: read(&runs_file(&t.id)), task: Some(t) });
    }
    let mut folders = vec![unsafe { s.GetFolder(&"\\".into()) }.map_err(said)?];
    while let Some(f) = folders.pop() {
        unsafe {
            if let Ok(l) = f.GetFolders(0) { for i in 1..=l.Count().unwrap_or(0) { if let Ok(x) = l.get_Item(&VARIANT::from(i)) { let p = x.Path().map(|p| p.to_string()).unwrap_or_default(); if p != "\\Microsoft" && p != own_folder() && !p.starts_with("\\shellBay") { folders.push(x) } } } }
            let Ok(l) = f.GetTasks(0) else { continue };
            for i in 1..=l.Count().unwrap_or(0) { if let Some(o) = l.get_Item(&VARIANT::from(i)).ok().and_then(|t| other(&t)) { out.others.push(o) } }
        }
    }
    // those that run an agent first
    out.others.sort_by_key(|o| (o.agent.is_none(), !o.on, o.name.to_lowercase()));
    Ok(out)
}
fn other(t: &IRegisteredTask) -> Option<Other> {
    unsafe {
        let xml = t.Xml().ok()?.to_string();
        let command = part(&xml, "Command").filter(|c| script(c))?;
        let (args, folder) = (part(&xml, "Arguments").unwrap_or_default(), part(&xml, "WorkingDirectory").unwrap_or_default());
        let (line, (when, time), on, last) = (format!("{command} {args}"), when(&xml), t.Enabled().is_ok_and(|b| b.as_bool()), t.LastRunTime().ok().and_then(local));
        let state = t.State().ok();
        Some(Other {
            path: t.Path().ok()?.to_string(), name: t.Name().ok()?.to_string(), agent: agent_in(&line, &folder), runs: as_typed(line.trim()), folder, when, time, on, busy: state == Some(TASK_STATE_RUNNING),
            next: t.NextRunTime().ok().filter(|_| on).and_then(local), code: last.as_ref().and_then(|_| t.LastTaskResult().ok()), last,
        })
    }
}

/// Puts a task in Windows' schedule, or changes it there.
pub fn save(v: &Value) -> Result<(), String> {
    let mut t: Task = serde_json::from_value(v.clone()).map_err(|_| "That task is not complete".to_owned())?;
    t.title = clean_line(&t.title, 80);
    checked(&t)?;
    // a copy that is being worked on would leave tasks behind that start it
    if !installed() && env::var_os("SHELLBAY_TASKS").is_none() { return Err("Only an installed copy can schedule tasks".into()) }
    let exe = env::current_exe().map_err(|e| e.to_string())?.display().to_string();
    let no = VARIANT::default();
    unsafe { own(&service().map_err(said)?, true).map_err(said)?.RegisterTask(&t.id.as_str().into(), &xml(&t, &exe).into(), TASK_CREATE_OR_UPDATE.0, &no, &no, TASK_LOGON_INTERACTIVE_TOKEN, &no) }.map_err(said)?;
    let mut all: Vec<Task> = read(&file());
    match all.iter_mut().find(|x| x.id == t.id) { Some(x) => *x = t, None => all.push(t) }
    keep(&file(), &all)
}
pub fn drop(id: &str) -> Result<(), String> {
    let mut all: Vec<Task> = read(&file());
    if !all.iter().any(|t| t.id == id) { return Err("That task is no longer here".into()) }
    if let Ok(f) = service().and_then(|s| own(&s, false)) && unsafe { f.GetTask(&id.into()) }.is_ok() { unsafe { f.DeleteTask(&id.into(), 0) }.map_err(said)? }
    all.retain(|t| t.id != id);
    let _ = fs::remove_file(runs_file(id));
    keep(&file(), &all)
}
/// The path of one of shellBay's own, or of another one that is listed.
fn path_of(id: &str) -> String { if id.starts_with('\\') { id.into() } else { format!("{}\\{id}", own_folder()) } }
pub fn turn(id: &str, on: bool) -> Result<(), String> { find(&path_of(id)).and_then(|t| unsafe { t.SetEnabled(VARIANT_BOOL::from(on)) }).map_err(said) }
pub fn run_now(id: &str) -> Result<(), String> { find(&path_of(id)).and_then(|t| unsafe { t.Run(&VARIANT::default()) }).map(|_| ()).map_err(said) }
/// This PC's clock, in seconds since 1970 as if it were in Greenwich, so days and hours are the person's.
fn clock() -> i64 {
    let mut t = unsafe { std::mem::zeroed::<windows_sys::Win32::Foundation::SYSTEMTIME>() };
    unsafe { windows_sys::Win32::System::SystemInformation::GetLocalTime(&mut t) };
    days_to(i64::from(t.wYear), i64::from(t.wMonth), i64::from(t.wDay)) * 86_400 + i64::from(t.wHour) * 3600 + i64::from(t.wMinute) * 60 + i64::from(t.wSecond)
}
/// Days since 1970 of a date.
fn days_to(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let (era, mp) = (y.div_euclid(400), (m + 9) % 12);
    let yoe = y - era * 400;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + (153 * mp + 2) / 5 + d - 1 - 719_468
}
/// A task as an agent asks for it, in the chat's folder and with the chat's own command. now is clock()'s.
fn asked_for(a: &Value, about: &Value, now: i64) -> Result<Task, String> {
    let words = |v: &Value| v.as_str().unwrap_or("").trim().to_owned();
    let at = if let Some(n) = a["in_minutes"].as_f64() {
        if !(1.0..=527_040.0).contains(&n) { return Err("in_minutes is from 1 to a year".into()) }
        // up to the next whole minute, so it is never early
        (now + (n * 60.0) as i64 + 59).div_euclid(60) * 60
    } else {
        let t = words(&a["at"]);
        let c = re!(r"^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)$").captures(&t).ok().flatten().ok_or("Say when: in_minutes, or at as 2026-12-31 09:00 on this PC's clock")?;
        let n = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<i64>().ok()).unwrap_or(0);
        if !(1..=12).contains(&n(2)) || !(1..=31).contains(&n(3)) || n(4) > 23 || n(5) > 59 { return Err("That is not a day and time".into()) }
        days_to(n(1), n(2), n(3)) * 86_400 + n(4) * 3600 + n(5) * 60
    };
    if at <= now { return Err("That time has passed".into()) }
    let from = local(at as f64 / 86_400.0 + 25_569.0).ok_or("That is not a day and time")?;
    // February 31 would be a day in March
    let asked = words(&a["at"]);
    if a["in_minutes"].is_null() && !asked.starts_with(&from[..10]) { return Err("There is no such day".into()) }
    let day = (at.div_euclid(86_400) + 4).rem_euclid(7) as u8;
    let (every, days) = match words(&a["repeat"]).as_str() {
        "" | "once" => (Every::Once, vec![]), "hourly" => (Every::Hour, vec![]), "daily" => (Every::Days, (0..7).collect()), "weekdays" => (Every::Days, (1..6).collect()), "weekly" => (Every::Days, vec![day]),
        _ => return Err("repeat is once, hourly, daily, weekdays or weekly".into()),
    };
    let t = Task { id: uuid::Uuid::new_v4().to_string(), title: clean_line(&words(&a["title"]), 80), command: words(&about["command"]), account: about["account"].as_str().map(str::to_owned), cwd: words(&about["folder"]), prompt: words(&a["prompt"]), every, days, from: from[..10].into(), time: from[11..16].into(), wake: false };
    checked(&t)?;
    Ok(t)
}
/// What an agent asks to have done later: the task, ready to save, and when it runs, in words.
pub fn ask_for(a: &Value, about: &Value) -> Result<(Value, String), String> {
    let t = asked_for(a, about, clock())?;
    let when = match t.every { Every::Once => format!("on {} at {}", t.from, t.time), Every::Hour => format!("every hour from {} on {}", t.time, t.from), Every::Days if t.days.len() == 7 => format!("every day at {}", t.time), Every::Days if t.days.len() == 5 => format!("on weekdays at {}", t.time), Every::Days => format!("every {} at {}", DAYS[t.days[0] as usize], t.time) };
    Ok((serde_json::to_value(&t).map_err(|e| e.to_string())?, when))
}
/// shellBay's own tasks, for an agent: id, title, folder and when each runs next.
pub fn own_tasks() -> Result<Vec<(String, String, String, Option<String>)>, String> {
    let all: Vec<Task> = read(&file());
    if all.is_empty() { return Ok(vec![]) }
    let f = service().and_then(|s| own(&s, false)).ok();
    Ok(all.into_iter().map(|t| { let next = f.as_ref().and_then(|f| unsafe { f.GetTask(&t.id.as_str().into()).ok().filter(|x| x.Enabled().is_ok_and(|b| b.as_bool()))?.NextRunTime().ok() }).and_then(local); (t.id, t.title, t.cwd, next) }).collect())
}
/// Takes all of shellBay's own out of Windows' schedule. The uninstaller does this.
pub fn drop_all() {
    let Ok(s) = service() else { return };
    let Ok(f) = own(&s, false) else { return };
    unsafe {
        if let Ok(l) = f.GetTasks(1) { for n in (1..=l.Count().unwrap_or(0)).filter_map(|i| l.get_Item(&VARIANT::from(i)).ok()?.Name().ok()).collect::<Vec<_>>() { let _ = f.DeleteTask(&n, 0); } }
        if let Ok(root) = s.GetFolder(&"\\".into()) { let _ = root.DeleteFolder(&own_folder().trim_start_matches('\\').into(), 0); }
    }
}

/// What Windows starts at the time of a task.
pub fn run() {
    let Some(id) = env::args().nth(2) else { return };
    let Some(t) = read::<Task>(&file()).into_iter().find(|t| t.id == id) else { return };
    let mut runs: Vec<Run> = read(&runs_file(&id));
    let last = runs.iter().rev().find_map(|r| r.session.clone());
    let ask = json!({ "t": "task", "re": 1, "command": t.command, "cwd": t.cwd, "account": t.account, "title": t.title, "prompt": t.prompt, "after": last });
    let pipes = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().expect("no threads");
    let got = pipes.block_on(async {
        let (tell, mut heard) = tokio::sync::mpsc::unbounded_channel();
        let peer = ensure_keeper(&home(), move |h| if let Heard::Said(_, m) = h && m["re"] == 1 { let _ = tell.send(m); }).await.map_err(|_| "shellBay could not be started".to_owned())?;
        peer.send(&ask);
        match tokio::time::timeout(Duration::from_secs(90), heard.recv()).await {
            Ok(Some(m)) => match m["error"].as_str() { Some(e) if e.contains("does not know") => Err("It needs the newest shellBay. Choose \"Quit and end all sessions\" in the tray once, then open shellBay again.".into()), Some(e) => Err(e.to_owned()), None => Ok(m["result"]["id"].as_str().map(str::to_owned)) },
            _ => Err("shellBay did not answer".into()),
        }
    });
    let (session, note) = match got { Ok(s) => (s, String::new()), Err(e) => (None, e) };
    runs.push(Run { at: now(), session, note });
    let cut = runs.len().saturating_sub(RUNS);
    let _ = keep(&runs_file(&id), &runs[cut..]);
}

#[cfg(test)]
fn sample() -> Task { Task { id: uuid::Uuid::new_v4().to_string(), title: "Tests & <notes>".into(), command: "claude".into(), account: None, cwd: env::temp_dir().display().to_string(), prompt: "Run the tests".into(), every: Every::Days, days: vec![1, 3], from: "2099-01-05".into(), time: "09:30".into(), wake: false } }
#[test]
fn an_agent_can_ask_for_a_task() {
    // Tuesday, December 29, 2026, 22:30:20
    let now = days_to(2026, 12, 29) * 86_400 + 22 * 3600 + 30 * 60 + 20;
    let about = json!({ "command": "claude --permission-mode auto", "folder": env::temp_dir().display().to_string(), "account": null });
    let of = |a: Value| { let mut a = a; a["title"] = "Check".into(); a["prompt"] = "Look at the deploy".into(); asked_for(&a, &about, now) };
    let t = of(json!({ "in_minutes": 20 })).unwrap();
    assert_eq!((t.from.as_str(), t.time.as_str(), &t.every, t.command.as_str()), ("2026-12-29", "22:51", &Every::Once, "claude --permission-mode auto"), "never early");
    let t = of(json!({ "in_minutes": 120 })).unwrap();
    assert_eq!((t.from.as_str(), t.time.as_str()), ("2026-12-30", "00:31"), "over midnight");
    let t = of(json!({ "at": "2027-01-01 09:05", "repeat": "weekly" })).unwrap();
    assert_eq!((t.from.as_str(), t.time.as_str(), t.days), ("2027-01-01", "09:05", vec![5]), "a Friday");
    assert_eq!(of(json!({ "at": "2027-01-01 09:05", "repeat": "weekdays" })).unwrap().days, [1, 2, 3, 4, 5]);
    for a in [json!({}), json!({ "at": "2026-12-29 10:00" }), json!({ "at": "tomorrow" }), json!({ "at": "2027-13-01 09:00" }), json!({ "at": "2027-02-31 09:00" }), json!({ "in_minutes": 0 }), json!({ "in_minutes": 5, "repeat": "often" })] { assert!(of(a.clone()).is_err(), "{a}") }
    assert!(asked_for(&json!({ "in_minutes": 5, "title": "x" }), &about, now).is_err(), "with nothing to do");
}
#[test]
fn a_task_says_when_it_runs() {
    let of = |t: &Task| when(&xml(t, r"C:\a\b.exe"));
    let t = sample();
    assert_eq!(of(&t), ("Mon, Wed".into(), Some("09:30".into())));
    assert_eq!(of(&Task { days: vec![5, 1, 2, 3, 4], ..t.clone() }).0, "Weekdays");
    assert_eq!(of(&Task { days: (0..7).collect(), ..t.clone() }).0, "Every day");
    assert_eq!(of(&Task { every: Every::Once, ..t.clone() }), ("Once".into(), Some("09:30".into())));
    assert_eq!(of(&Task { every: Every::Hour, ..t }), ("Every hour".into(), None));
    assert_eq!(when("<Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers>").0, "When you sign in");
    assert_eq!(when("<Triggers><CalendarTrigger><StartBoundary>2026-12-07T10:00:00</StartBoundary><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger></Triggers>"), ("Every day".into(), Some("10:00".into())));
    assert_eq!(when("<Triggers />").0, "Only when started by hand");
    assert_eq!(local(46_373.5).as_deref(), Some("2026-12-17T12:00:00"));
    assert_eq!(local(0.0), None);
}
#[test]
fn what_cannot_be_scheduled_is_refused() {
    let bad = |f: fn(&mut Task)| { let mut t = sample(); f(&mut t); checked(&t).is_err() };
    assert!(checked(&sample()).is_ok());
    assert!(bad(|t| t.id = "x\" /delete".into()) && bad(|t| t.prompt = " ".into()) && bad(|t| t.days.clear()) && bad(|t| t.time = "9:30<".into()) && bad(|t| t.from = "soon".into()) && bad(|t| t.cwd = r"C:\not here\at all".into()) && bad(|t| t.title = String::new()));
}
#[test]
fn scripts_and_the_agents_in_them_are_told_apart() {
    assert!(script("powershell.exe") && script(r"C:\Program Files\Git\usr\bin\bash.exe") && script(r#""M:\a b\run_daily.cmd""#) && !script(r"C:\Program Files\Mozilla Firefox\firefox.exe") && !script(""));
    let dir = env::temp_dir().join(format!("shellbay-test-schedule-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("a.cmd"), "@echo off\r\nrem not codex\r\nclaude -p \"go\"\r\n").unwrap();
    fs::write(dir.join("b.ps1"), "# runs claude some day\nnpm test\n").unwrap();
    let d = dir.display().to_string();
    assert_eq!(agent_in("cmd /c a.cmd", &d), Some("claude"));
    assert_eq!(agent_in(&format!("powershell -File \"{d}\\b.ps1\""), ""), None);
    assert_eq!(agent_in("bash -lc 'codex exec hi'", ""), Some("codex"));
    assert_eq!(agent_in(r"node C:\claude-tools\x.js", ""), None);
    fs::remove_dir_all(dir).unwrap();
}
