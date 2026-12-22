# Engine Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New Claude and Codex chats run their agent as an engine (data in, data out) instead of a terminal. The chat is driven by events, with approval cards, native menus and an "Open in terminal" switch.

**Architecture:** The keeper starts the engine process with pipes, as it starts a terminal now. A translator per agent turns the engine's lines into one `Event` shape. The keeper sets the session's status from those events, keeps the recent ones, and sends them to windows as `{t:"engine"}`. The window's chat draws from them, and sends `say`, `answer`, `set` and `stop` back.

**Tech Stack:** Rust (keeper, serde_json), React and TypeScript (ui), node:test window tests with fake agents on PATH.

**Spec:** `docs/superpowers/specs/2026-12-22-engine-mode-design.md`

## Global Constraints

- Engine mode only for `Agent::Claude` and `Agent::Codex` with `remote == None`. Copilot, other commands and ssh sessions are unchanged.
- Claude engine command: `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompts host --permission-prompt-tool stdio`, plus `--resume <chat>` when resuming, plus the model, effort and permission flags the user's command already had.
- Codex engine command: `codex app-server`, JSON-RPC 2.0, one JSON object per line. Handshake `initialize` (clientInfo `{name:"shellbay",title:"shellBay",version:<app version>}`), then the `initialized` notification, then `thread/start {cwd}` or `thread/resume {threadId}`.
- The engine process gets the same environment a terminal session gets (`launch::fresh_env`, `CLAUDE_CONFIG_DIR` for an account, `SHELLBAY_SESSION`), and opens no console window.
- Engine and terminal never run on one chat at the same time.
- Copy rules: buttons say what they do. Sentence case, no semicolons. No hard-coded model or effort lists: they come from Claude's `initialize` reply (`models[].value/displayName/supportedEffortLevels`, `current_permission_mode`) and from Codex `model/list` and `permissionProfile/list`.
- Line endings: keep each file's own (`git diff --stat` must equal `git diff --ignore-cr-at-eol --stat`). Never `sed -i` repo files.
- No commits per task. The release script commits, and only when Matt says "release".
- Test windows stay invisible.

## Review Focus

1. The engine exits in the middle of a turn: the session must end with a note and "Start again", not stay Working. Test in Task 4.
2. A window opens, or reopens, after events were sent: it must show the reply so far and any open approval (backlog replay). Test in Task 4.
3. An approval answered in one window must leave the other window's card at once (`asked` event). Test in Task 6.
4. A message sent while Claude works waits for the turn and then goes. One sent while Codex works joins the turn (steer). The chat says which. Test in Task 5.
5. An account session's engine runs under that account (`CLAUDE_CONFIG_DIR`). Test in Task 1.

---

### Task 1: An engine session and its command

**Files:**
- Modify: `app/src/base/types.rs` (Session), `shared/types.ts` (Session), `app/src/keeper/launch.rs`
- Test: `app/src/keeper/launch.rs` (its `#[cfg(test)]` module)

**Interfaces:**
- Produces: `Session.engine: bool` (serde default false, TS `engine?: boolean`). `pub fn engine_plan(agent: Agent, command: &str, chat: Option<&str>) -> Result<Plan, String>` in launch.rs (same `Plan` as `plan`). `pub fn uses_engine(s: &Session) -> bool`: true for a Claude or Codex session with no remote.
- New Claude and Codex sessions are created with `engine = uses_engine(&s)`, where sessions are made in `actions.rs`. Sessions that exist keep `false`.

- [ ] **Step 1: Write the failing tests** `claude_runs_as_an_engine_with_its_own_flags`: `engine_plan(Claude, "claude --model haiku --effort high", Some("abc"))` has args starting with the Global Constraints flags in that order and containing `--model haiku`, `--effort high` and `--resume abc`. `codex_runs_as_its_app_server`: `engine_plan(Codex, "codex -m gpt-6.3-astra", None).args == ["app-server"]` and `.model == Some("gpt-6.3-astra")`. The Codex model goes in `thread/start`, so `Plan` gains `model: Option<String>`. `only_local_claude_and_codex_use_the_engine`: `uses_engine` is true for local Claude and Codex, false for Copilot, Command and a Claude session with `remote: Some(..)`.
- [ ] **Step 2: Run** `cd app && cargo test --bin shellbay engine` and expect FAIL (no `engine_plan`).
- [ ] **Step 3: Implement** `Plan.model`, `engine_plan` and `uses_engine` in launch.rs. Reuse `words()` and `without_request()` to keep the user's flags. Add `engine` to both Session types and set it where sessions are created. In `Keeper::start`, the account branch stays shared, so engine sessions get `CLAUDE_CONFIG_DIR` too: add `engine_plan_keeps_the_account` asserting the env built for an account session contains `CLAUDE_CONFIG_DIR` (extract the env building into `fn env_for(s: &Session, p: &Plan) -> Result<Env, String>` and test that).
- [ ] **Step 4: Run** the same command and expect PASS. Then run `npx tsc --noEmit` clean.

### Task 2: The engine process, the shared events and Claude's translator

**Files:**
- Create: `app/src/keeper/engine/mod.rs`, `app/src/keeper/engine/claude.rs`, `app/src/keeper/engine/fixtures/claude.jsonl` (trimmed lines from the spike log `claude-spike/log2.txt`: init, a text delta, a tool_use, a can_use_tool request, a tool_result, a result, a rate_limit_event, a control_response to set_model)
- Modify: `app/src/keeper/mod.rs` (`mod engine;`)

**Interfaces:**
- Produces, in `engine/mod.rs`:
  - `pub struct Proc` with `pub fn start(file: &Path, args: &[String], cwd: &str, env: &Env, line: impl Fn(String) + Send + 'static, over: impl FnOnce(i64) + Send + 'static) -> io::Result<Proc>`, `pub fn send(&self, line: &str)`, `pub fn kill(&self)`, `pub pid: u32`. Uses `std::process::Command` with piped stdio and `CREATE_NO_WINDOW` (0x08000000). One reader thread per pipe, and stderr goes to `keeper.log`.
  - `#[derive(Serialize, Clone, Debug, PartialEq)] #[serde(tag = "k", rename_all = "camelCase")] pub enum Event { Text { d: String }, Step { n: String, tool: String, about: String }, StepEnd { n: String, out: String, failed: bool }, File { path: String, diff: String }, Ask { ask: String, tool: String, about: String, input: Value, always: bool }, Asked { ask: String }, Turn, TurnEnd { failed: Option<String> }, Choices { models: Vec<Choice>, modes: Vec<String> }, Now { model: String, effort: String, mode: String }, Limits { v: Value }, Plan { items: Value }, Exit { code: i64 } }` and `pub struct Choice { id: String, name: String, efforts: Vec<String> }`.
  - `pub enum Ask { Say(String), Answer { ask: String, allow: Allow }, Set { model: Option<String>, effort: Option<String>, mode: Option<String> }, Stop }` and `pub enum Allow { Once, Always, Deny }`.
- Produces, in `engine/claude.rs`: `pub struct Claude` (holds open asks by request id, with their input and suggestions, and the current model, effort and mode), `pub fn heard(&mut self, line: &str) -> (Vec<Event>, Vec<String>)` (events, and lines to write back), `pub fn ask(&mut self, a: Ask) -> Vec<String>` (lines to write), `pub fn opening() -> Vec<String>` (the `initialize` request).
- Mapping: `stream_event` with a text delta gives `Text`. An assistant `tool_use` gives `Step` (`about` = command, file path or description). The `tool_result` for that id gives `StepEnd`. `can_use_tool` gives `Ask`, with `always` true when it has `permission_suggestions`. A result gives `TurnEnd` (`failed` = Some(text) when its subtype is not success). `initialize` reply gives `Choices` (from `models`) and `Now`. A `set_model` or `set_permission_mode` reply gives `Now`. `rate_limit_event` gives `Limits`. `Answer` writes a `control_response` with `{behavior:"allow", updatedInput}`, adds `updatedPermissions` from the stored suggestions for `Always`, and uses `{behavior:"deny", message:"Denied in shellBay"}` for `Deny`, then emits `Asked`. `Set` writes `set_model`, `set_permission_mode`, and `apply_flag_settings {settings:{effortLevel}}` for effort. `Stop` writes `interrupt`. `Say` writes `{type:"user",message:{role:"user",content}}`.

- [ ] **Step 1: Write the failing tests** (`#[cfg(test)]` in claude.rs, reading the fixture): `claudes_lines_become_events` asserts the event list for the fixture in order (Choices with `models[0].id == "default"` and efforts `["low","medium","high","xhigh","max"]`, Now, Text, Step `tool:"Bash", about:"git --version"`, Ask `tool:"Bash", always:true`, StepEnd, Limits, TurnEnd `failed:None`). `answering_always_sends_the_suggested_rule` asserts the written line has `behavior:"allow"` and `updatedPermissions` equal to the fixture's suggestion, and that `Asked` follows. `deny_and_stop_write_what_claude_expects` checks the deny `message` and `{"subtype":"interrupt"}`. Plus a `Proc` test, `a_process_echoes_lines_and_reports_its_end`: start `node -e` echoing stdin lines, send two lines, receive both, kill, `over` gets called.
- [ ] **Step 2: Run** `cargo test --bin shellbay engine::` and expect FAIL.
- [ ] **Step 3: Implement** mod.rs and claude.rs to that mapping.
- [ ] **Step 4: Run** and expect PASS.

### Task 3: Codex's translator

**Files:**
- Create: `app/src/keeper/engine/codex.rs`, `app/src/keeper/engine/fixtures/codex.jsonl` (trimmed from `codex-spike/log.txt`: initialize result, model/list result, permissionProfile/list result, thread/start result, turn/started, item/started commandExecution, item/agentMessage/delta, item/commandExecution/requestApproval, item/completed commandExecution, item/completed fileChange (write one by hand from the generated `FileChange` type if the log has none), account/rateLimits/updated, turn/completed)

**Interfaces:**
- Consumes: `Event`, `Ask`, `Allow` from Task 2.
- Produces: `pub struct Codex` with `pub fn new(cwd: String, chat: Option<String>, model: Option<String>) -> Codex`, `pub fn opening(&mut self) -> Vec<String>` (initialize), and `heard`/`ask` with Claude's signatures. It tracks its own request ids, and after `initialize` answers it sends `initialized`, `model/list`, `permissionProfile/list`, then `thread/start {cwd, model}` or `thread/resume {threadId}`. `thread()` gives the thread id once known (the keeper stores it as `chat_id`).
- Mapping: `item/agentMessage/delta` gives `Text`. `item/started` and `item/completed` for commandExecution give `Step`/`StepEnd`, and for fileChange give `File` per change. `item/commandExecution/requestApproval` and `item/fileChange/requestApproval` give `Ask` (`always:true`). `Answer` replies `{decision:"accept"|"acceptForSession"|"decline"}`. `turn/started` gives `Turn`. `turn/completed` gives `TurnEnd` (failed when the turn's status is failed, with its error message). `turn/plan/updated` gives `Plan {items}`. `account/rateLimits/updated` gives `Limits`. The `model/list` and `permissionProfile/list` results give `Choices`. `Say` sends `turn/start` when idle and `turn/steer` when a turn is running. `Set` stores model, effort and mode and sends them on the next `turn/start` (`model`, `effort`, `sandboxPolicy`/`approvalPolicy` from the profile id), then emits `Now`. `Stop` sends `turn/interrupt`.

- [ ] **Step 1: Write the failing tests:** `codex_opens_its_thread_after_the_handshake` (feeding the initialize result yields lines whose methods are `initialized`, `model/list`, `permissionProfile/list`, `thread/start` with the cwd). `codexs_lines_become_events` (the event list for the fixture, with Choices efforts including `"ultra"` and modes `[":read-only",":workspace",":danger-full-access"]`). `a_message_during_a_turn_steers_it` (`Say` after `turn/started` writes `turn/steer`, and after `turn/completed` writes `turn/start`). `a_new_model_goes_with_the_next_turn`.
- [ ] **Step 2: Run** `cargo test --bin shellbay engine::codex` and expect FAIL.
- [ ] **Step 3: Implement** codex.rs.
- [ ] **Step 4: Run** and expect PASS.

### Task 4: The keeper runs engine sessions

**Files:**
- Modify: `app/src/keeper/mod.rs` (Msg, Live, start, started, status), `app/src/keeper/actions.rs` (new actions)
- Create: `test/engine-fake.mjs` (one fake engine for both agents: chooses Claude or Codex by its args, answers the handshake, and acts on message text: "hello" gives a short reply, "ask" asks to run `npm test` then replies, "die" exits with code 3 mid-turn, "slow" works 60 s)
- Test: `test/keeper.test.ts`

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces:
  - `Msg::EngineLine { id, run, line }` and `Msg::EngineOver { id, run, code }`.
  - `Live.engine: Option<EngineLive>`, where `EngineLive { proc: Proc, talk: Talk, backlog: VecDeque<Event> }` (most 2000) and `enum Talk { Claude(Claude), Codex(Codex) }`. For an engine session, `Live.pty` becomes `Option<Pty>`. That is the one structural change. Every `l.pty.` use is guarded.
  - Window messages sent: `{t:"engine", id, e: Event}`. Window actions: `say {id,text}`, `answer {id,ask,allow:"once"|"always"|"deny"}`, `set {id,model?,effort?,mode?}`, `stop {id}`. `attach` on an engine session replies with `{engine: [..backlog]}`.
  - Status from events: Turn gives Working, Ask gives NeedsYou (note = "Asks to " + tool), Asked gives Working, TurnEnd gives Done (`failed` sets `failed` and the note), Exit gives Ended with note "It stopped (code N)". Turn also sets `started = true` and `asked`/`title` from the message sent, as `signal()` does for `TurnStart`.
- Fake agents: the keeper test writes `claude.cmd` and `codex.cmd` into a temp `bin` on PATH that run `node test/engine-fake.mjs <agent> %*`, as `test/app/changes.mjs` does for pretend.mjs.

- [ ] **Step 1: Write the failing tests** in keeper.test.ts: `an engine session answers, and a window that comes later catches up` (start `claude`, `say` "hello", then a second client attaches and its backlog has `Text` and `TurnEnd`, and the status is Done). `an engine that dies mid-turn ends the session with a note` ("die": status Ended, note matches /stopped \(code 3\)/, and no Working remains after 2 s). `an approval waits for an answer and goes on after it` ("ask": status NeedsYou, `answer once`, then Working, then Done). `codex keeps its thread as the chat` (`chat_id` equals the fake's thread id).
- [ ] **Step 2: Run** `node --no-warnings --test test/keeper.test.ts` and expect the 4 new tests to FAIL.
- [ ] **Step 3: Implement** the keeper wiring, `env_for` reuse and the actions.
- [ ] **Step 4: Run** and expect PASS. Then run the whole `npm test` and expect green.

### Task 5: The chat speaks to the engine

**Files:**
- Create: `ui/engine.ts`
- Modify: `ui/bay.ts` (actions), `ui/Chat.tsx`, `ui/postbox.ts`
- Create: `test/app/engine.mjs`. Extend `test/app/drive.mjs` with a helper that installs the fake engines on PATH.

**Interfaces:**
- Consumes: the wire from Task 4.
- Produces: `bay.say(id, text)`, `bay.answer(id, ask, allow)`, `bay.set(id, {model?, effort?, mode?})` and `bay.stop(id)`. In `ui/engine.ts`: `useEngine(id): { reply: string, steps: Step[], step: Step | null, asks: AskCard[], choices: Choices | null, now: Now | null, working: boolean, plan: TodoItem[] | null }`, which folds the backlog and the live events. `reply` resets on `Turn`. `Step` and `AskCard` mirror the Rust events.
- Chat for `s.engine`: the send button calls `bay.say` (Codex at once, steering mid-turn; Claude through the postbox queue, which waits for `!working` instead of reading the screen). The live reply shows as the agent's growing message until `TurnEnd`, after which the saved history takes over. The Working line takes its step and timer from `step`. Stop calls `bay.stop`. The plan pins from `plan` as today. `say.ts` and screen reading are not used for engine sessions.
- Copy for a Claude message while working: "Goes by itself when Claude is done working." (as now). For Codex: "Sent. Codex reads it at its next step."

- [ ] **Step 1: Write the failing window test** `test/app/engine.mjs`: open a Claude engine session, send "hello", and the reply streams into the chat (`/Hello from the engine/`). Send "slow", then "and this" while working: it shows "Goes by itself when Claude is done working", and after Stop it goes and the fake logs it. Same for Codex: "slow" then "and this" shows "Sent. Codex reads it at its next step." and the fake logs `turn/steer`. The Working line shows "Running a command: npm test" during "ask".
- [ ] **Step 2: Run** `node --test --test-timeout=240000 test/app/engine.mjs` and expect FAIL.
- [ ] **Step 3: Implement** engine.ts, the bay actions and the Chat branch. Build with `npx vite build` and cargo, as in the project notes.
- [ ] **Step 4: Run** and expect PASS. Then run `npm run test:app` and expect no regressions in terminal-session chats.

### Task 6: Approval cards

**Files:**
- Create: `ui/Approval.tsx`
- Modify: `ui/Chat.tsx`, `ui/style.css`
- Test: `test/app/engine.mjs`

**Interfaces:**
- Consumes: `asks` from `useEngine`, and `bay.answer`.
- Produces: `<Approval card={AskCard} onAnswer={(allow) => void} />`. Heading "{Agent} asks to {run a command | edit a file | use {tool}}", the command or file shown as the chat shows steps, and buttons "Allow", "Always allow" (only when `always`) and "Deny". Keys 1, 2 and 3 work while it shows. It replaces today's screen-read ask box for engine sessions.

- [ ] **Step 1: Write the failing tests:** "ask" shows the card with `npm test` and three buttons. "Allow" removes it and the reply arrives. A second window open on the same session loses its card at the same moment (Review Focus 3). "Deny" makes the fake log a deny with "Denied in shellBay".
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and expect PASS.

### Task 7: Menus for model, effort and permissions

**Files:**
- Create: `ui/EngineMenus.tsx`
- Modify: `ui/Chat.tsx` (footer), `ui/style.css`
- Test: `test/app/engine.mjs`

**Interfaces:**
- Consumes: `choices`, `now` and `bay.set`.
- Produces: the footer's model, effort and permission controls open a menu in the style of Matt's screenshot (a list with a check mark on the current item, number keys 1 to 9, Effort as a sub-list of the chosen model's efforts, and a separator). Choosing sends `bay.set` and the label changes when the agent confirms (`Now`). For terminal sessions the footer stays as it is.

- [ ] **Step 1: Write the failing tests:** the model menu lists exactly the fake's models in its order, with a check on the current one. Choosing the second sends `set_model` (Claude) and the label changes after the reply. For Codex, the choice goes with the next `turn/start` (the fake logs `model`). The effort sub-list shows the chosen model's efforts only.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and expect PASS.

### Task 8: Open in terminal, and back

**Files:**
- Modify: `app/src/keeper/actions.rs`, `app/src/keeper/mod.rs`, `ui/Chat.tsx`, `ui/Tabs.tsx` (or wherever the session's terminal tab is chosen)
- Test: `test/keeper.test.ts`, `test/app/engine.mjs`

**Interfaces:**
- Produces: the keeper action `mode {id, engine: bool}`. Going to the terminal refuses while a turn runs, with "Stop it first, or wait until it is done", and the chat offers "Stop and open in terminal". Otherwise it kills the engine, sets `engine = false`, and starts the terminal with resume on the same `chat_id`. Going back kills the terminal, sets `engine = true` and starts the engine with resume. A button "Open in terminal" sits in the chat's footer, and "Back to chat" sits above the terminal of a session that was an engine.

- [ ] **Step 1: Write the failing tests:** keeper: `a chat moves to the terminal and back with the same chat id` (the fake records the resume id both ways, and only one process runs at a time). Window: "Open in terminal" shows the terminal with the pretend Claude screen, and "Back to chat" shows the chat with the earlier messages.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and expect PASS. Then run the full suite: `npm test` and `npm run test:app`.

### Final check against the real agents (not automated)

Run one real Claude chat and one real Codex chat in the built app, and confirm each of these:
- a reply streams in
- an approval card works
- a model change applies
- an effort change applies (Claude's `apply_flag_settings` was only seen to be accepted, not to take effect)
- Stop works
- Open in terminal and back works

Report each to Matt. Ask about releasing.
