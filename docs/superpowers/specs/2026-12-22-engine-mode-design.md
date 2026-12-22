# Engine mode for Claude and Codex: design

## Why

shellBay runs every agent in a real terminal and reads its screen to know what it is doing. Most of the bugs that reach Matt come from that reading: flicker while a dot blinks, a message Claude put back in its box after Escape, a step label that is missed, a menu that can only type a slash command and wait. Claude's and Codex's own desktop apps do not read a screen. They run the agent as an engine and talk to it in data. Matt wants the chat to feel like those apps: menus that apply at once, approval cards, clean live text.

## What we proved (2026-12-22 spikes, scratchpad `codex-spike/` and `claude-spike/`)

**Codex** (`codex app-server`, JSON-RPC over stdin and stdout, types from `codex app-server generate-ts`):
- uses the existing ChatGPT sign-in, with no login step
- `model/list` gives models and their effort levels, and `permissionProfile/list` gives read-only, workspace and full access
- `turn/start` takes model, effort, approval policy and sandbox for that turn and the ones after
- approvals arrive as a request (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`), answered accept or decline
- streams reply text, command output, file changes, token use and limits
- `turn/steer` adds to a running turn, and `turn/interrupt` stops it
- saves the chat in `~/.codex/sessions`, so `codex resume <id>` opens it in a terminal

**Claude** (`claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompts host --permission-prompt-tool stdio`):
- control requests: `initialize` (gives the slash commands), `set_model`, `set_permission_mode`, `interrupt`
- approvals arrive as `can_use_tool` with the tool, its input and "always allow" suggestions. Without `--permission-prompt-tool stdio`, every prompt is silently denied
- streams text deltas, tool calls, results with session id and cost, and limit events
- saves to its normal jsonl, so `claude --resume <id>` opens it in a terminal

**Neither agent makes to-do lists in Matt's setup today.** Claude Code 2.1.355 has no to-do tool, and Codex GPT-6.3-astra sent no plan when asked. Engine mode keeps the to-do view for when they come back. It does not bring them back.

## Goals

- New Claude and Codex chats run as an engine. The chat view is driven by events, with no screen reading.
- Model, effort and permissions are native menus that apply at once (Codex: on the next turn it starts, which is immediate when idle. Claude: at once).
- Approvals are cards in the chat: Allow, Always allow (from the agent's own suggestion) and Deny.
- Stop works at once (interrupt). A message sent while it works is added to the running turn (Codex steer) or waits (Claude), and the chat says which.
- "Open in terminal" hands the same chat to the real CLI, and closing that terminal hands it back.
- A chat survives closing shellBay's window, as terminals do now, because the keeper holds the engine.

## Non-goals (first version)

- Copilot, other commands and remote (ssh) sessions stay terminal sessions as they are.
- No change to how history, search and backups read the saved chat files.
- No new to-do source.

## Anti-goals

- A chat that looks done but whose engine died. An engine that exits says so in the chat, with Start again.
- Two programs writing to one chat at once. Engine and terminal never run on the same chat together.

## Approaches considered

1. **Native menus that work the terminal's own picker:** keeps everything, but still reads the screen and still waits. Rejected by Matt for the cleaner result.
2. **Engine mode where the agent supports it, terminal on demand (chosen):** cleanest result, and the terminal is still one click away.
3. **Engine only, no terminal:** loses the escape hatch for anything the engine protocol does not cover yet.

## The design

**Where the engine runs.** The keeper starts the engine process and owns it, as it owns a terminal now: spawn, read framed JSON lines, write requests, stop. It passes each event to the window over the existing wire, and keeps the recent ones so a window that opens later catches up. Accounts work as now: the same environment (config folder per account) is passed to the engine.

**One shape for both agents.** A small translation layer per agent turns engine events into one set the chat understands: reply text (growing), step started or finished (tool, what it is about, output), file change (with the diff), approval asked, question asked, limits, model and mode now, turn started, turn done or failed. The chat view draws only from these. Saved history is read from the agent's files as now, so reopening a chat looks the same.

**The chat view.** It keeps today's look. It gains approval cards, menus on the footer controls, and an exact step label and timer, because steps come as events.

**Switching to the terminal.** "Open in terminal" waits for the turn to end (or asks to stop it), stops the engine, and starts the CLI with resume on the same chat id. Closing that terminal, or "Back to chat", stops the CLI and starts the engine with resume. The chat id stays the same throughout.

**Chats that already exist.** Chats running in a terminal now stay terminal chats. Reopening an old Claude or Codex chat opens it in engine mode.

## Calls I made (Matt can overturn any)

- Engine mode is the default for new Claude and Codex chats, with no setting at first.
- The engine lives in the keeper, not the window, so it survives window restarts.
- Claude messages sent while it works wait for the turn (Claude's engine has no steer). Codex messages steer.
- First version order: keeper engine host, then Codex chat, then Claude chat, then the terminal switch.

## Left to the builder

The exact event names in the shared shape, the wire messages between keeper and window, and how many recent events the keeper holds.
