use super::shell::powershell;
use crate::{base::{text::is_chat_id, types::{Agent, Remote, Session}}, re};
use fancy_regex::Regex;
use std::{collections::{BTreeMap, HashMap}, env, os::windows::process::CommandExt, path::PathBuf, process::{Command, Stdio}, sync::{Mutex, OnceLock}};

pub type Env = BTreeMap<String, String>;

/// What one session's agent needs in order to report to shellBay.
#[derive(Default)]
pub struct Hooks { /** What to ask it first. */ pub request: Option<String>, pub claude_settings: Option<String>, pub copilot_plugin: Option<String> }
pub struct Plan { pub file: PathBuf, pub args: Vec<String>, pub env: Vec<(&'static str, String)>, pub chat: Option<String>, /** For an engine that takes its model with the chat rather than the command. */ pub model: Option<String> }

// Codex reports through its window title and terminal alerts, which needs no trust question.
// TOML single quotes, so nothing here depends on how a shell treats double quotes.
const CODEX: [&str; 4] = [
    "tui.notification_condition='always'", "tui.notification_method='osc9'",
    "tui.notifications=['approval-requested','agent-turn-complete']", "tui.terminal_title=['status','session-id','thread-title']",
];

pub fn agent_of(command: &str) -> Agent {
    let found = re!(r#"^\s*(?:&\s*)?(?:"([^"]+)"|'([^']+)'|(\S+))"#).captures(command).ok().flatten();
    let Some(first) = found.and_then(|m| (1..4).find_map(|i| m.get(i)).map(|g| g.as_str().to_owned())) else { return Agent::Shell };
    let name = first.rsplit(['\\', '/']).next().unwrap_or("").to_lowercase();
    match [".cmd", ".exe", ".ps1"].iter().find_map(|e| name.strip_suffix(e)).unwrap_or(&name) { "claude" => Agent::Claude, "codex" => Agent::Codex, "copilot" => Agent::Copilot, _ => Agent::Command }
}

/// Options and subcommands with which the user names a chat.
fn own_chat(agent: Agent) -> &'static Regex {
    if agent == Agent::Codex { re!(r"\s+(?:resume|fork)(?=\s|$)(?:\s+(?:--last|[^\s-]\S*))?") }
    else { re!(r"\s+(?:(?:--continue|--fork-session|-c)(?=\s|$)|(?:--resume|--session-id|-r)(?=[\s=]|$)(?:[ =]+[^\s-]\S*)?)") }
}

/// The words of a command as they were typed, and whether something else follows it. "escape" is the shell's own.
fn words(command: &str, escape: char) -> (Vec<&str>, bool) {
    let (mut out, mut from, mut quote, mut deep, mut skip) = (vec![], None::<usize>, None::<char>, 0, false);
    for (i, c) in command.char_indices() {
        if std::mem::take(&mut skip) { continue }
        if let Some(q) = quote { if c == q { quote = None } else if c == escape && q == '"' { skip = true } continue }
        if deep == 0 && c.is_whitespace() && c != '\n' { if let Some(f) = from.take() { out.push(&command[f..i]) } continue }
        if c == '&' && out.is_empty() && from.is_none() { out.push("&"); continue }
        if deep == 0 && matches!(c, ';' | '|' | '&' | '<' | '>' | '\n') { if let Some(f) = from { out.push(&command[f..i]) } return (out, true) }
        from.get_or_insert(i);
        match c { '"' | '\'' => quote = Some(c), '(' | '{' => deep += 1, ')' | '}' => deep -= 1, c if c == escape => skip = true, _ => {} }
    }
    if let Some(f) = from { out.push(&command[f..]) }
    (out, quote.is_some() || deep != 0)
}

// Options followed by one value, by any number of them, those that belong to the first request or name a chat, and those that make it run once without a window.
type Options = [&'static str; 4];
const CLAUDE_OPTIONS: Options = [
    " --agent --agents --append-system-prompt --append-system-prompt-file --system-prompt --system-prompt-file --system-prompt-snapshot --autocompact --debug -d --debug-file --effort --environment --fallback-model --input-format --json-schema --max-budget-usd --max-turns --model --name -n --output-format --permission-mode --permission-prompts --permission-prompt-tool --plugin-dir --plugin-url --prompt-suggestions --remote-control --remote-control-session-name-prefix --setting-sources --settings --worktree -w ",
    " --add-dir --allowedTools --allowed-tools --disallowedTools --disallowed-tools --betas --file --mcp-config --tools ",
    " --continue -c --fork-session --resume -r --session-id --from-pr --teleport --cloud ", " --print -p --background --bg ",
];
const CODEX_OPTIONS: Options = [
    " --config -c --enable --disable --remote --remote-auth-token-env --env --model -m --local-provider --profile -p --sandbox -s --cd -C --add-dir --ask-for-approval -a ", "", " --last --image -i ", "",
];
const COPILOT_OPTIONS: Options = [
    " --add-dir --add-github-mcp-tool --add-github-mcp-toolset --additional-mcp-config --agent --auto-tier --bash-env -C --context --disable-mcp-server --dynamic-retrieval --enable-mcp-server --extension-preload --extension-sdk-path --log-dir --log-level --max-ai-credits --max-autopilot-continues --mcp-github-auth --mode --model --mouse --name -n --output-format --plugin-dir --reasoning-effort --share --stream --usage-output-file ",
    " --allow-tool --allow-url --available-tools --deny-tool --deny-url --excluded-tools --secret-env-vars ",
    " --interactive -i --continue --resume -r --session-id --connect --attachment ", " --prompt -p ",
];

/// The command for continuing a chat: its options, without the first request, which would be sent again, or the chat it named.
/// What cannot be told apart is left out, so at worst an option is missing.
fn without_request(agent: Agent, command: &str, escape: char) -> String {
    let options = match agent { Agent::Claude => CLAUDE_OPTIONS, Agent::Codex => CODEX_OPTIONS, Agent::Copilot => COPILOT_OPTIONS, _ => return command.into() };
    let (all, more) = words(command, escape);
    let start = if all.first() == Some(&"&") { 2 } else { 1 }.min(all.len());
    let program = all[..start].join(" ");
    if more { return program }
    let (mut keep, mut takes, mut first) = (vec![program.as_str()], 0, true);
    for &w in &all[start..] {
        if w == "--" { break }
        if w.starts_with('-') {
            let (name, whole) = w.split_once('=').map_or((w, false), |(n, _)| (n, true));
            let is = |i: usize| options[i].contains(&format!(" {name} "));
            if is(3) { return program }
            if is(2) { takes = 0; continue }
            // 1: one value. 2: any number. 3: not known, so only something that does not look like a request
            takes = if whole { 0 } else if is(0) { 1 } else if is(1) { 2 } else { 3 };
            keep.push(w);
        } else if takes == 1 || takes == 2 || takes == 3 && !known_alone(w) && !w.contains(|c: char| c.is_whitespace() || "\"'(`".contains(c)) {
            keep.push(w);
            if takes != 2 { takes = 0 }
        } else {
            if agent == Agent::Codex && first && ["exec", "e", "review"].contains(&w) { return program }
            (takes, first) = (0, false);
        }
    }
    keep.join(" ")
}
/// Codex's own commands are never an option's value.
fn known_alone(w: &str) -> bool { ["exec", "e", "review", "resume", "fork"].contains(&w) }

/// True when the command turns off the agent's own permission checks.
pub fn skips_permissions(command: &str) -> bool {
    agent_of(command) != Agent::Command && re!(r"(?i)--dangerously-|bypassPermissions|--yolo\b|--allow-all(-tools)?\b|danger-full-access|approval_policy\W{1,3}never|\s(-a|--ask-for-approval)[\s=]+never\b").is_match(command).unwrap_or(true)
}

/// A request that arrives whole through PowerShell and the small scripts that agents are installed with. Those lose what comes after a double quote or a line end.
/// The space in front keeps it from being read as an option.
fn one_line(request: &str) -> String {
    let t = request.split(['\r', '\n']).map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("  ").replace('"', "'").replace(char::is_control, " ");
    format!(" {}{}", t, if t.ends_with('\\') { " " } else { "" })
}

pub fn plan(agent: Agent, command: &str, chat: Option<&str>, resume: bool, hooks: Hooks) -> Result<Plan, String> {
    if chat.is_some_and(|c| !is_chat_id(c)) { return Err("That is not a valid chat ID".into()) }
    if resume && chat.is_none() { return Err("There is no chat ID to continue".into()) }
    let (file, strings) = (powershell(), |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    if agent == Agent::Shell { return Ok(Plan { file, args: strings(&["-NoLogo", "-NoExit"]), env: vec![], chat: None, model: None }) }
    // Continuing by ID replaces whatever chat the command named. A new session keeps it, and reports its ID once it runs.
    let named = own_chat(agent);
    let names = !resume && named.is_match(command).unwrap_or(false);
    let command = if resume && agent.chats() { without_request(agent, command, '`') } else { command.to_owned() };
    let mut id = chat.map(str::to_owned);
    let (mut extra, mut env): (Vec<String>, Vec<(&'static str, String)>) = (vec![], vec![]);
    let fresh = |id: &mut Option<String>| id.get_or_insert_with(|| uuid::Uuid::new_v4().to_string()).clone();
    match agent {
        Agent::Claude => {
            if !names { extra.extend([if resume { "--resume" } else { "--session-id" }.into(), fresh(&mut id)]) }
            // a copy gets its ID from here, so what it says can be read from the start
            else if re!(r"^(?=.*\s--fork-session(?:\s|$))(?=.*\s(?:--resume|-r)[\s=])(?!.*\s--session-id)").is_match(&command).unwrap_or(false) { extra.extend(["--session-id".into(), fresh(&mut id)]) }
            if let Some(f) = hooks.claude_settings { extra.extend(["--settings".into(), f]) }
            env.push(("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN", "1".into())); // its full-screen mode keeps nothing to scroll back to
        }
        Agent::Copilot => {
            if resume { extra.push(format!("--resume={}", fresh(&mut id))) } else if !names { extra.extend(["--session-id".into(), fresh(&mut id)]) }
            if let Some(d) = hooks.copilot_plugin { extra.extend(["--plugin-dir".into(), d]) }
        }
        Agent::Codex => {
            extra.extend(CODEX.iter().flat_map(|v| ["-c".to_string(), v.to_string()]));
            extra.push("--no-alt-screen".into()); // without its full-screen mode, earlier output can be scrolled back to
            if resume { extra.extend(["resume".into(), fresh(&mut id)]) }
        }
        _ => {}
    }
    if let Some(r) = hooks.request.filter(|_| agent.chats() && !resume) {
        if agent == Agent::Copilot { extra.push("--interactive".into()) }
        extra.push(one_line(&r));
    }
    let script = script(agent, &command, &extra, &mut env)?;
    Ok(Plan { file, args: strings(&["-NoLogo", "-Command", &script]), env, chat: id, model: None })
}

/// The PowerShell script that runs the user's command with shellBay's own arguments after it.
fn script(agent: Agent, command: &str, extra: &[String], env: &mut Vec<(&'static str, String)>) -> Result<String, String> {
    // An agent that updates itself is gone for some seconds. Only a plain name is put in the script
    let program = words(command, '`').0.first().copied().unwrap_or_default().to_owned();
    let wait = if agent.chats() && re!(r"^[A-Za-z0-9_.\\-]+$").is_match(&program).unwrap_or(false) {
        format!("if (-not (Get-Command '{program}' -ErrorAction Ignore)) {{ Write-Host '{program} is not there right now. It may be updating itself, so shellBay keeps trying again for a minute.'; for ($shellbay = 0; $shellbay -lt 60 -and -not (Get-Command '{program}' -ErrorAction Ignore); $shellbay++) {{ Start-Sleep 1 }} }}\n")
    } else { String::new() };
    // Only the user's own command is script text. shellBay's values travel separately and are never read as script.
    let script = if extra.is_empty() { format!("{wait}{command}\nexit $LASTEXITCODE") } else {
        env.push(("SHELLBAY_ARGS", serde_json::to_string(&extra).map_err(|e| e.to_string())?));
        format!("{wait}[string[]]$shellbay = ConvertFrom-Json $env:SHELLBAY_ARGS; Remove-Item Env:SHELLBAY_ARGS\n{command} @shellbay\nexit $LASTEXITCODE")
    };
    Ok(script)
}

/// The permission modes Claude offers, from its own help. Kept for each command, because reading them takes a second.
pub fn claude_modes(s: &Session) -> Vec<String> {
    static KNOWN: OnceLock<Mutex<HashMap<String, Vec<String>>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    if let Some(m) = known.lock().ok().and_then(|k| k.get(&s.command).cloned()) { return m }
    let found = (|| {
        let mut env = vec![];
        let script = script(Agent::Claude, &without_request(Agent::Claude, &s.command, '`'), &["--help".into()], &mut env)?;
        let env = env_for(s, env)?;
        let out = Command::new(powershell()).args(["-NoLogo", "-Command", &script]).current_dir(&s.cwd).env_clear().envs(&env).stdin(Stdio::null()).creation_flags(crate::base::home::NO_WINDOW).output().map_err(|e| e.to_string())?;
        Ok::<_, String>(modes_in(&String::from_utf8_lossy(&out.stdout)))
    })().unwrap_or_default();
    if !found.is_empty() && let Ok(mut k) = known.lock() { k.insert(s.command.clone(), found.clone()); }
    found
}
/// The choices its help lists for --permission-mode.
pub fn modes_in(help: &str) -> Vec<String> {
    let Some(rest) = help.find("--permission-mode").map(|at| &help[at..]) else { return vec![] };
    let Some(from) = rest.find("(choices:") else { return vec![] };
    let list = &rest[from..from + rest[from..].find(')').unwrap_or(rest.len() - from)];
    re!(r#""([^"]+)""#).captures_iter(list).filter_map(|c| c.ok().map(|c| c[1].to_owned())).collect()
}

/// What an agent's program starts with: the user's environment, the Claude account it runs under, and what shellBay adds.
pub fn env_for(s: &Session, extra: Vec<(&'static str, String)>) -> Result<Env, String> {
    let mut env = fresh_env();
    if let Some(name) = &s.account {
        let dir = crate::base::home::homes().of_account(name).cloned().ok_or_else(|| format!("The Claude account \"{name}\" is not on this PC anymore"))?;
        env.insert("CLAUDE_CONFIG_DIR".into(), dir.display().to_string());
    }
    env.extend(extra.into_iter().chain([("SHELLBAY_SESSION", s.id.clone()), ("SHELLBAY_HOME", crate::base::home::home().display().to_string()), ("TERM_PROGRAM", "shellBay".into()), ("COLORTERM", "truecolor".into())]).map(|(k, v)| (k.to_owned(), v)));
    Ok(env)
}

/// The program agents start for shellBay's tools: this one.
fn tools_program() -> String { env::current_exe().map(|p| p.display().to_string()).unwrap_or_default() }
/// Claude's settings for shellBay's tools, as a file: PowerShell drops the double quotes of JSON given to a .cmd, as npm installs Claude.
/// It is in the temp folder, as the install folder may not be writable, and is written again whenever a chat starts.
/// A command with a setting chosen in the chat, such as a permission mode or a model, in place of the one it had, so the chat comes back with it.
pub fn with_setting(command: &str, flag: &str, value: &str) -> String {
    let short = match flag { "--model" => Some("-m"), _ => None };
    let mut out = command.to_owned();
    for f in std::iter::once(flag).chain(short) {
        out = fancy_regex::Regex::new(&format!(r"\s{}(?:=|\s+)\S+", fancy_regex::escape(f))).unwrap().replace_all(&out, "").into_owned();
    }
    // a mode chosen later wins over skipping permissions
    if flag == "--permission-mode" { out = out.split(' ').filter(|w| *w != "--dangerously-skip-permissions" && *w != "--allow-dangerously-skip-permissions").collect::<Vec<_>>().join(" ") }
    format!("{} {flag} {value}", out.trim_end())
}

/// A Codex command with the sandbox chosen in the chat in place of the one it had. None for a permission Codex has from its own settings, which a command cannot name.
pub fn with_codex_mode(command: &str, mode: &str) -> Option<String> {
    let sandbox = match mode { ":read-only" => "read-only", ":workspace" => "workspace-write", ":danger-full-access" => "danger-full-access", _ => return None };
    let out = fancy_regex::Regex::new(r"\s(?:-s|--sandbox)(?:=|\s+)\S+|\s(?:--yolo|--dangerously-bypass-approvals-and-sandbox|--full-auto)(?=\s|$)").unwrap().replace_all(command, "").into_owned();
    Some(format!("{} --sandbox {sandbox}", out.trim_end()))
}

/// A Codex command with the reasoning effort chosen in the chat.
pub fn with_codex_effort(command: &str, effort: &str) -> String {
    let out = fancy_regex::Regex::new(r"\s(?:-c|--config)(?:=|\s+)model_reasoning_effort=\S+").unwrap().replace_all(command, "").into_owned();
    format!("{} -c model_reasoning_effort={effort}", out.trim_end())
}

fn tools_config() -> Result<String, String> {
    use std::hash::{Hash, Hasher};
    let me = tools_program();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    me.hash(&mut h);
    let file = env::temp_dir().join(format!("shellbay-tools-{:x}.json", h.finish()));
    let text = serde_json::json!({ "mcpServers": { "shellbay": { "command": me, "args": ["--tools"] } } }).to_string();
    if std::fs::read_to_string(&file).ok().as_deref() != Some(&text) { std::fs::write(&file, &text).map_err(|e| format!("shellBay could not write its tools' settings for Claude: {e}"))? }
    Ok(file.display().to_string())
}

/// Claude and Codex as engines: shellBay sends them data and reads data back, with no terminal.
pub const CLAUDE_ENGINE: [&str; 11] = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompts", "host", "--permission-prompt-tool", "stdio"];
/// Engine mode is new. SHELLBAY_ENGINE turns it on (1) or off (0) whatever the default is.
const ENGINE_DEFAULT: bool = true;
pub fn engine_on() -> bool { match env::var("SHELLBAY_ENGINE").as_deref() { Ok("1") => true, Ok("0") => false, _ => ENGINE_DEFAULT } }
/// Only a Claude or Codex on this PC can run as an engine.
pub fn can_use_engine(s: &Session) -> bool { matches!(s.agent, Agent::Claude | Agent::Codex) && s.remote.is_none() }
pub fn uses_engine(s: &Session) -> bool { can_use_engine(s) && engine_on() }

/// How a chat's agent is started as an engine. The user's own options stay, without a first request or a chat it named.
pub fn engine_plan(agent: Agent, command: &str, chat: Option<&str>, resume: bool) -> Result<Plan, String> {
    if chat.is_some_and(|c| !is_chat_id(c)) { return Err("That is not a valid chat ID".into()) }
    if resume && chat.is_none() { return Err("There is no chat ID to continue".into()) }
    let command = without_request(agent, command, '`');
    let (mut id, mut env, mut model) = (chat.map(str::to_owned), vec![], None);
    let (run, extra) = match agent {
        Agent::Claude => {
            let mut e: Vec<String> = CLAUDE_ENGINE.iter().map(|s| s.to_string()).collect();
            e.extend([if resume { "--resume" } else { "--session-id" }.into(), id.get_or_insert_with(|| uuid::Uuid::new_v4().to_string()).clone()]);
            // the permission menu offers bypass, which Claude refuses later unless it was started allowing it. It does not start in it
            if !command.contains("dangerously-skip-permissions") { e.push("--allow-dangerously-skip-permissions".into()) }
            // shellBay's tools, with which it finds the other chats and sends them messages. They ask no permission
            e.extend(["--mcp-config".into(), tools_config()?, "--allowedTools".into(), "mcp__shellbay__list_chats,mcp__shellbay__send_message,mcp__shellbay__aal_lookup,mcp__shellbay__aal_define,mcp__shellbay__aal_feedback,mcp__shellbay__leave_group,mcp__shellbay__remove_from_group,mcp__shellbay__open_terminal,mcp__shellbay__read_terminal,mcp__shellbay__update_plan,mcp__shellbay__wrap_up,mcp__shellbay__offer_chat,mcp__shellbay__read_chat,mcp__shellbay__search_chats,mcp__shellbay__browser_open,mcp__shellbay__browser_read,mcp__shellbay__browser_click,mcp__shellbay__browser_type,mcp__shellbay__browser_screenshot,mcp__shellbay__browser_tabs,mcp__shellbay__show_artifact,mcp__shellbay__publish_artifact".into()]);
            (command, e)
        }
        Agent::Codex => {
            // its model goes with the chat it starts, and most options belong to its window, not its server.
            // Its config overrides stay as they were typed, before app-server, which takes them too. app-server refuses --profile.
            let (w, _) = words(&command, '`');
            let start = if w.first() == Some(&"&") { 2 } else { 1 }.min(w.len());
            model = w.iter().enumerate().find_map(|(i, x)| if *x == "-m" || *x == "--model" { w.get(i + 1).map(|v| v.to_string()) } else { x.strip_prefix("--model=").map(str::to_owned) });
            let mut run = w[..start].to_vec();
            let mut i = start;
            while i < w.len() {
                if matches!(w[i], "-c" | "--config") && i + 1 < w.len() { run.extend([w[i], w[i + 1]]); i += 2; continue }
                if w[i].starts_with("--config=") { run.push(w[i]) }
                i += 1;
            }
            // TOML's single quotes, as PowerShell drops double quotes when Codex is a .cmd, as npm installs it. Codex passes on only the settings it is told to
            let me = tools_program();
            if me.contains('\'') { return Err("shellBay is in a folder whose name has a ' in it, which Codex cannot be told".into()) }
            (run.join(" "), vec!["-c".into(), format!("mcp_servers.shellbay.command='{me}'"), "-c".into(), "mcp_servers.shellbay.args=['--tools']".into(), "-c".into(), "mcp_servers.shellbay.env_vars=['SHELLBAY_SESSION','SHELLBAY_HOME','SHELLBAY_BROWSER_KEY']".into(), "-c".into(), "mcp_servers.shellbay.tool_timeout_sec=200".into(), "app-server".to_string()])
        }
        _ => return Err("Only Claude and Codex run as an engine".into()),
    };
    let script = script(agent, &run, &extra, &mut env)?;
    Ok(Plan { file: powershell(), args: vec!["-NoLogo".into(), "-Command".into(), script], env, chat: id.filter(|_| agent == Agent::Claude), model })
}

/// The permission mode a Codex command starts with, when it skips its sandbox.
pub fn codex_start_mode(command: &str) -> Option<String> {
    if agent_of(command) != Agent::Codex { return None }
    let command = without_request(Agent::Codex, command, '`');
    let (w, _) = words(&command, '`');
    // a sandbox it was given, or one chosen in the chat
    let sandbox = w.iter().enumerate().find_map(|(i, x)| if matches!(*x, "-s" | "--sandbox") { w.get(i + 1).copied() } else { x.strip_prefix("--sandbox=") });
    match sandbox { Some("read-only") => return Some(":read-only".into()), Some("workspace-write") => return Some(":workspace".into()), _ => {} }
    let full = w.iter().enumerate().any(|(i, x)| matches!(*x, "--yolo" | "--dangerously-bypass-approvals-and-sandbox" | "--sandbox=danger-full-access") || (matches!(*x, "-s" | "--sandbox") && w.get(i + 1) == Some(&"danger-full-access")));
    full.then(|| ":danger-full-access".to_owned())
}

/// Windows' own ssh. SHELLBAY_SSH is for the tests.
pub fn ssh() -> Result<PathBuf, String> {
    let file = env::var_os("SHELLBAY_SSH").map_or_else(|| PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join(r"System32\OpenSSH\ssh.exe"), PathBuf::from);
    if file.is_file() { Ok(file) } else { Err("Windows’ OpenSSH client is not installed. It is under Optional features in Windows’ Settings.".into()) }
}
/// A name from the SSH settings, or name@address. Never something ssh would read as an option.
pub fn host_ok(host: &str) -> bool { host.len() <= 255 && re!(r"^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9_][A-Za-z0-9_.-]*$").is_match(host).unwrap_or(false) }

/// For a server's shell, which takes everything between single quotes as it is.
fn quoted(t: &str) -> String { format!("'{}'", t.replace('\'', r"'\''")) }

/// A session on a server: its command runs there in the person's own shell, so that it is found as usual.
pub fn remote(r: &Remote, command: &str, resume: bool, forward: &[String]) -> Result<Plan, String> {
    if !host_ok(&r.host) { return Err("That is not the name of a server".into()) }
    let agent = agent_of(command);
    let named = own_chat(agent);
    let mut chat = r.chat.clone().filter(|c| resume && is_chat_id(c));
    let mut run = if chat.is_some() { without_request(agent, command, '\\') } else { command.to_owned() };
    match (agent, &chat) {
        (Agent::Claude | Agent::Copilot, Some(c)) => run += &format!(" --resume={c}"),
        (Agent::Claude | Agent::Copilot, None) if !named.is_match(command).unwrap_or(false) => { let c = uuid::Uuid::new_v4().to_string(); run += &format!(" --session-id={c}"); chat = Some(c) }
        // its ID is only known on the server, so it shows its own list
        (Agent::Codex, _) if resume => run = format!("{} resume", without_request(agent, command, '\\')),
        _ => {}
    }
    let go = match r.folder.trim() { "" | "~" => String::new(), f => format!("cd {} && ", f.strip_prefix("~/").map_or_else(|| quoted(f), |rest| format!("~/{}", quoted(rest)))) };
    let shell = r#"exec "${SHELL:-/bin/sh}""#;
    let line = match (go.is_empty(), run.trim()) { (true, "") => None, (_, "") => Some(format!("{go}{shell} -l")), (_, c) => Some(format!("{go}{shell} -lic {}", quoted(c))) };
    let mut args: Vec<String> = ["-t", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "StrictHostKeyChecking=ask"].map(String::from).into();
    args.extend(forward.iter().cloned());
    args.extend(["--".into(), r.host.clone()]);
    args.extend(line);
    Ok(Plan { file: ssh()?, args, env: vec![], chat, model: None })
}

/// The environment a newly opened terminal would get, even if shellBay has been running for weeks.
pub fn fresh_env() -> Env {
    use winreg::{RegKey, enums::*, types::FromRegValue};
    let saved = |root, key: &str| -> Vec<(String, String)> {
        RegKey::predef(root).open_subkey(key).map(|k| k.enum_values().flatten().filter(|(_, v)| matches!(v.vtype, REG_SZ | REG_EXPAND_SZ)).filter_map(|(n, v)| Some((n, String::from_reg_value(&v).ok()?))).collect()).unwrap_or_default()
    };
    let mine = env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)));
    layer(mine.filter(|(k, _)| !nested(k)).collect(), &saved(HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"), &saved(HKEY_CURRENT_USER, "Environment"))
}

/// Marks left by a surrounding agent or by Electron. The user's own *_HOME settings are kept.
fn nested(name: &str) -> bool {
    re!(r"(?i)^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CODEX_(?!HOME$).*|COPILOT_(?!HOME$).*|ELECTRON_.*|SHELLBAY_.*|WEBVIEW2_.*|NO_COLOR|FORCE_COLOR|TERM)$").is_match(name).unwrap_or(false)
}

/// Puts the values saved in Windows over a running process's older ones. Names ignore case, as Windows does.
fn layer(base: Vec<(String, String)>, machine: &[(String, String)], user: &[(String, String)]) -> Env {
    let mut out: BTreeMap<String, (String, String)> = BTreeMap::new();
    fn set(out: &mut BTreeMap<String, (String, String)>, k: &str, v: String) { out.entry(k.to_uppercase()).and_modify(|e| e.1 = v.clone()).or_insert((k.into(), v)); }
    for (k, v) in base { set(&mut out, &k, v) }
    let mut paths: Vec<String> = vec![];
    for saved in [machine, user] {
        for (k, v) in saved {
            let v = re!("%([^%]+)%").replace_all(v, |m: &fancy_regex::Captures<'_, str>| out.get(&m[1].to_uppercase()).map_or_else(|| m[0].to_owned(), |e| e.1.clone())).into_owned();
            match k.to_uppercase().as_str() {
                "PATH" => paths.extend(v.split(';').map(str::to_owned)),
                "USERNAME" | "PSMODULEPATH" | "ELECTRON_RUN_AS_NODE" => {} // the machine-wide ones describe the system account
                n if n.starts_with("SHELLBAY_") => {}
                _ => set(&mut out, k, v),
            }
        }
    }
    if let Some((_, old)) = out.remove("PATH") { paths.extend(old.split(';').map(str::to_owned)) }
    let mut seen = std::collections::HashSet::new();
    paths.retain(|p| !p.is_empty() && seen.insert(p.to_lowercase()));
    out.into_values().chain([("PATH".into(), paths.join(";"))]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "00000001-0000-4000-8000-000000000000";
    fn sent(p: &Plan) -> Vec<String> { p.env.iter().find(|e| e.0 == "SHELLBAY_ARGS").map(|e| serde_json::from_str(&e.1).unwrap()).unwrap_or_default() }

    #[test]
    fn agents_are_known_however_they_are_typed() {
        for (c, a) in [("claude --model haiku", Agent::Claude), (r#"& "C:\x y\claude.cmd" -p"#, Agent::Claude), ("codex.exe", Agent::Codex), ("npm start", Agent::Command), ("  ", Agent::Shell), ("claude-x", Agent::Command)] { assert_eq!(agent_of(c), a, "{c}") }
    }
    #[test]
    fn a_chat_is_continued_by_its_id() {
        let p = plan(Agent::Claude, "claude --resume old --model haiku", Some(ID), true, Hooks::default()).unwrap();
        assert_eq!(sent(&p), ["--resume", ID]);
        assert!(p.args[2].contains("\nclaude --model haiku @shellbay\n"), "{}", p.args[2]);
        let own = plan(Agent::Claude, "claude -c", None, false, Hooks::default()).unwrap();
        assert!(own.chat.is_none() && own.args[2].contains("\nclaude -c\n"));
        assert!(plan(Agent::Claude, "claude", Some("x; rm"), true, Hooks::default()).is_err());
        assert_eq!(plan(Agent::Codex, "codex resume --last", Some(ID), true, Hooks::default()).map(|p| sent(&p)[9..].to_vec()).unwrap(), ["resume", ID]);
    }
    #[test]
    fn continuing_keeps_the_options_and_not_the_request() {
        for (agent, command, left) in [
            (Agent::Claude, r#"claude "delete the old logs""#, "claude"),
            (Agent::Claude, "claude --verbose 'fix it; now' --model haiku", "claude --verbose --model haiku"),
            (Agent::Claude, r#"& "C:\x y\claude.cmd" --add-dir a "b c" --model=opus go"#, r#"& "C:\x y\claude.cmd" --add-dir a "b c" --model=opus"#),
            (Agent::Claude, r#"claude --append-system-prompt "be brief" "say `"hi`" now" -c"#, r#"claude --append-system-prompt "be brief""#),
            (Agent::Claude, "claude -p 'sum it up' --output-format json", "claude"),
            (Agent::Claude, "claude --new-thing 'do the work'", "claude --new-thing"),
            (Agent::Claude, "claude (Get-Content ask.txt -Raw) --ide", "claude --ide"),
            (Agent::Claude, "claude 'go'; echo done", "claude"),
            (Agent::Claude, "claude -- 'go'", "claude"),
            (Agent::Codex, "codex -m gpt-5 -c a='b c' 'write the tests'", "codex -m gpt-5 -c a='b c'"),
            (Agent::Codex, "codex exec --json 'write the tests'", "codex"),
            (Agent::Copilot, "copilot -i 'write the tests' --banner", "copilot --banner"),
        ] { assert_eq!(without_request(agent, command, '`'), left, "{command}") }
        assert_eq!(without_request(Agent::Claude, r"claude it\'s\ late --ide", '\\'), "claude --ide");
    }
    #[test]
    fn a_server_gets_one_quoted_command() {
        let line = |folder: &str, command: &str, chat: Option<&str>| {
            let r = Remote { host: "me@box".into(), folder: folder.into(), chat: chat.map(Into::into), ..Remote::default() };
            let p = remote(&r, command, chat.is_some(), &[]).unwrap();
            let at = p.args.iter().position(|a| a == "--").unwrap();
            p.args[at + 1..].to_vec()
        };
        assert_eq!(line("", "", None), ["me@box"]);
        assert_eq!(line("~/my app", "", None)[1], r#"cd ~/'my app' && exec "${SHELL:-/bin/sh}" -l"#);
        assert_eq!(line("/x'; rm -rf /'", "echo 'hi'", None)[1], r#"cd '/x'\''; rm -rf /'\''' && exec "${SHELL:-/bin/sh}" -lic 'echo '\''hi'\'''"#);
        assert_eq!(line("", "claude --resume old", Some(ID))[1], format!(r#"exec "${{SHELL:-/bin/sh}}" -lic 'claude --resume={ID}'"#));
        assert!(line("", "claude", None)[1].contains("claude --session-id="));
        for bad in ["-oProxyCommand=x", "a b", "", "a@-b", "a;b"] { assert!(!host_ok(bad), "{bad}") }
    }
    #[test]
    fn skipping_permissions_is_noticed() {
        for c in ["claude --dangerously-skip-permissions", "codex --yolo", "codex -a never", "copilot --allow-all-tools", "claude --permission-mode bypassPermissions"] { assert!(skips_permissions(c), "{c}") }
        for c in ["claude", "npm run x --yolo", "codex -a on-request"] { assert!(!skips_permissions(c), "{c}") }
    }
    #[test]
    fn saved_settings_win_over_old_ones() {
        let s = |v: &[(&str, &str)]| v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        let e = layer(s(&[("Path", r"C:\old;C:\a"), ("ROOT", "C:")]), &s(&[("PATH", r"%root%\a"), ("USERNAME", "SYSTEM"), ("X", "1")]), &s(&[("path", r"C:\b"), ("x", "2")]));
        assert_eq!((e["PATH"].as_str(), e["X"].as_str(), e.contains_key("USERNAME")), (r"C:\a;C:\b;C:\old", "2", false));
        assert!(nested("claude_code_x") && nested("CODEX_SANDBOX") && !nested("CODEX_HOME"));
    }
}

#[cfg(test)]
fn shellbay_args(p: &Plan) -> Vec<String> { p.env.iter().find(|(k, _)| *k == "SHELLBAY_ARGS").map(|(_, v)| serde_json::from_str(v).unwrap()).unwrap_or_default() }
#[test]
fn claude_runs_as_an_engine_with_its_own_flags() {
    let p = engine_plan(Agent::Claude, "claude --model haiku --effort high", Some("00000001-0000-4000-8000-000000000000"), true).unwrap();
    let a = shellbay_args(&p);
    assert!(a.contains(&"--allow-dangerously-skip-permissions".to_string()), "bypass can be chosen later, as the menu offers it");
    let tools = a.iter().position(|x| x == "--mcp-config").expect("shellBay's tools, so it can reach the other chats");
    // a file, as PowerShell drops the double quotes of JSON when the agent is a .cmd, as npm installs it
    assert!(a.iter().all(|x| !x.contains('"')), "nothing it is given has a double quote: {a:?}");
    let config: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[tools + 1]).unwrap()).unwrap();
    assert_eq!(config["mcpServers"]["shellbay"]["args"], serde_json::json!(["--tools"]));
    assert_eq!(config["mcpServers"]["shellbay"]["command"], std::env::current_exe().unwrap().display().to_string());
    assert!(a.iter().any(|x| x == "mcp__shellbay__list_chats,mcp__shellbay__send_message,mcp__shellbay__aal_lookup,mcp__shellbay__aal_define,mcp__shellbay__aal_feedback,mcp__shellbay__leave_group,mcp__shellbay__remove_from_group,mcp__shellbay__open_terminal,mcp__shellbay__read_terminal,mcp__shellbay__update_plan,mcp__shellbay__wrap_up,mcp__shellbay__offer_chat,mcp__shellbay__read_chat,mcp__shellbay__search_chats,mcp__shellbay__browser_open,mcp__shellbay__browser_read,mcp__shellbay__browser_click,mcp__shellbay__browser_type,mcp__shellbay__browser_screenshot,mcp__shellbay__browser_tabs,mcp__shellbay__show_artifact,mcp__shellbay__publish_artifact"), "they need no permission each time");
    assert_eq!(a[..12], ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompts", "host", "--permission-prompt-tool", "stdio", "--resume"]);
    assert_eq!(a[12], "00000001-0000-4000-8000-000000000000");
    assert!(p.args.last().unwrap().contains("claude --model haiku --effort high @shellbay"));
    let new = engine_plan(Agent::Claude, "claude", None, false).unwrap();
    assert!(shellbay_args(&new).contains(&"--session-id".to_string()) && new.chat.is_some());
}
#[test]
fn codex_runs_as_its_app_server() {
    let p = engine_plan(Agent::Codex, "codex -m gpt-6.3-astra", None, false).unwrap();
    let a = shellbay_args(&p);
    assert_eq!(a.last().map(String::as_str), Some("app-server"));
    let me = std::env::current_exe().unwrap().display().to_string();
    assert_eq!(a[..8], ["-c".to_string(), format!("mcp_servers.shellbay.command='{me}'"), "-c".into(), "mcp_servers.shellbay.args=['--tools']".into(), "-c".into(), "mcp_servers.shellbay.env_vars=['SHELLBAY_SESSION','SHELLBAY_HOME','SHELLBAY_BROWSER_KEY']".into(), "-c".into(), "mcp_servers.shellbay.tool_timeout_sec=200".into()], "shellBay's tools, so it can reach the other chats, with time for a publish");
    assert!(a.iter().all(|x| !x.contains('"')), "nothing it is given has a double quote, which PowerShell drops for a .cmd: {a:?}");
    // Codex gives the programs it starts only a few of its settings, so the tools are told which chat they are for
    assert!(a.iter().any(|x| x.contains("SHELLBAY_SESSION")));
    assert_eq!(p.model.as_deref(), Some("gpt-6.3-astra"));
    assert!(p.args.last().unwrap().contains("codex @shellbay"), "its model goes with the thread, not the command");
}
#[test]
fn codex_keeps_its_config_options_as_an_engine() {
    let p = engine_plan(Agent::Codex, "codex -m gpt-6.3-astra -c a='b c' --config=k=v --profile work -s danger-full-access --config x.y=1 'write the tests'", None, false).unwrap();
    assert_eq!(shellbay_args(&p).last().map(String::as_str), Some("app-server"));
    let script = p.args.last().unwrap();
    assert!(script.contains("\ncodex -c a='b c' --config=k=v --config x.y=1 @shellbay\n"), "the config options stay as the person typed them, before app-server: {script}");
    assert!(!script.contains("--profile") && !script.contains("-s "), "app-server refuses --profile, and its sandbox goes with the chat");
    assert_eq!(p.model.as_deref(), Some("gpt-6.3-astra"));
}
#[test]
fn a_codex_that_skips_its_sandbox_starts_with_full_access() {
    for c in ["codex --yolo", "codex --dangerously-bypass-approvals-and-sandbox", "codex -s danger-full-access", "codex --sandbox danger-full-access", "codex --sandbox=danger-full-access", r#"& "C:\x\codex.cmd" -m o --yolo"#] { assert_eq!(codex_start_mode(c).as_deref(), Some(":danger-full-access"), "{c}") }
    for c in ["codex", "codex 'use --yolo here'", "claude --yolo"] { assert_eq!(codex_start_mode(c), None, "{c}") }
}
#[test]
fn only_local_claude_and_codex_use_the_engine() {
    use crate::base::types::{Remote, Session};
    let s = |agent, remote| Session { agent, remote, ..Session::default() };
    assert!(can_use_engine(&s(Agent::Claude, None)) && can_use_engine(&s(Agent::Codex, None)));
    assert!(!can_use_engine(&s(Agent::Copilot, None)) && !can_use_engine(&s(Agent::Command, None)) && !can_use_engine(&s(Agent::Claude, Some(Remote::default()))));
}

#[test]
fn claudes_permission_modes_are_read_from_its_help() {
    let help = "  --permission-mode <mode>              Permission mode to use for the session\n                                        (choices: \"acceptEdits\", \"auto\",\n                                        \"bypassPermissions\", \"manual\",\n                                        \"dontAsk\", \"plan\")\n  --permission-prompts <target>         Who answers (choices: \"host\")";
    assert_eq!(modes_in(help), ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"]);
    assert!(modes_in("no such option").is_empty());
}

#[test]
fn an_engine_starts_under_its_account() {
    let s = Session { id: "s1".into(), agent: Agent::Claude, ..Session::default() };
    assert_eq!(env_for(&s, vec![]).unwrap()["SHELLBAY_SESSION"], "s1");
    // its tools reach the keeper that started it, whichever folder that keeps its data in
    assert_eq!(env_for(&s, vec![]).unwrap()["SHELLBAY_HOME"], crate::base::home::home().display().to_string());
    let gone = Session { account: Some("no-such-account-here".into()), ..s };
    assert!(env_for(&gone, vec![]).unwrap_err().contains("not on this PC anymore"), "an account that is gone stops it rather than using the usual one");
}

#[test]
fn a_copy_of_a_chat_gets_an_id_of_its_own() {
    let of = |c: &str| plan(Agent::Claude, c, None, false, Hooks::default()).unwrap();
    let old = "00000001-0000-4000-8000-000000000000";
    let p = of(&format!("claude --resume {old} --fork-session"));
    let id = p.chat.clone().unwrap();
    assert!(id != old && p.env.iter().any(|(k, v)| *k == "SHELLBAY_ARGS" && v.contains("--session-id") && v.contains(&id)));
    assert_eq!(of(&format!("claude --resume {old}")).chat, None, "one that is only continued keeps its own");
}
#[test]
fn a_setting_chosen_in_the_chat_goes_into_its_command() {
    // it comes back with it when the chat wakes or opens again
    assert_eq!(with_setting("claude", "--permission-mode", "bypassPermissions"), "claude --permission-mode bypassPermissions");
    assert_eq!(with_setting("claude --permission-mode plan --verbose", "--permission-mode", "acceptEdits"), "claude --verbose --permission-mode acceptEdits", "the one it had goes");
    assert_eq!(with_setting("claude --permission-mode=plan", "--permission-mode", "default"), "claude --permission-mode default");
    assert_eq!(with_setting("claude --dangerously-skip-permissions", "--permission-mode", "default"), "claude --permission-mode default", "a mode chosen later wins over skipping permissions");
    assert_eq!(with_setting(r#"& "C:\x y\claude.cmd" --model opus"#, "--model", "sonnet"), r#"& "C:\x y\claude.cmd" --model sonnet"#);
    assert_eq!(with_setting("claude -m opus", "--model", "sonnet"), "claude --model sonnet", "and its short name");
}
#[test]
fn a_codex_chat_keeps_what_was_chosen_in_it() {
    assert_eq!(with_codex_mode("codex --yolo", ":read-only").as_deref(), Some("codex --sandbox read-only"), "a sandbox chosen later wins over --yolo");
    assert_eq!(with_codex_mode("codex -s danger-full-access -m o3", ":workspace").as_deref(), Some("codex -m o3 --sandbox workspace-write"));
    assert_eq!(with_codex_mode("codex --sandbox=read-only", ":danger-full-access").as_deref(), Some("codex --sandbox danger-full-access"));
    assert_eq!(with_codex_mode("codex", ":my-profile"), None, "one Codex has from its own settings is not a sandbox");
    assert_eq!(with_codex_effort("codex -c model_reasoning_effort=low -c x=1", "high"), "codex -c x=1 -c model_reasoning_effort=high");
    // and it starts with it
    for (c, m) in [("codex --sandbox read-only", ":read-only"), ("codex -s workspace-write", ":workspace"), ("codex --sandbox danger-full-access", ":danger-full-access")] { assert_eq!(codex_start_mode(c).as_deref(), Some(m), "{c}") }
}
