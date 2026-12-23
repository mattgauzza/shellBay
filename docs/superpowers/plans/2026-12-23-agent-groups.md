# Agent groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Chats that message each other form one group; an agent can send to the whole group, leave it, or remove a member; the group pauses after a set number of agent messages without Matt.

**Architecture:** The keeper keeps a group id on each Session (`group`, empty for none) and letters held by the pause on the chat they are for (`held`). `tell_chat` joins and merges groups, sends to one or to all, and counts agent messages per group in memory; a message Matt sends from a window resets the count and lets the held letters go. The MCP tools gain `to: "group"`, `leave_group` and `remove_from_group`. The list draws one line per group and says "In a group with …".

**Tech Stack:** Rust keeper (app/src/keeper), React UI (ui/), node window tests (test/app).

**Spec:** docs/superpowers/specs/2026-12-22-agent-groups-design.md

## Global Constraints

- A chat is in one group at most. A group with one member left ends.
- Only chats that take messages (engine, not remote) can be in a group.
- The pause: default 10 agent messages in a row, 0 turns it off, chosen in Settings, saved in `<home>/groups.json` as `{"limit": N}`.
- Letters keep the current form so `logs::letter` still parses them: `[Message from "<name>"…]\n\n<text>\n\n[To answer, use shellBay…]`.
- Buttons and copy say what they do; no ALL CAPS labels.

## Review Focus

- A member that is asleep when the group sends: it wakes with the letter, like a single message does now.
- Sending to "group" from a chat in no group: a clear refusal that says to send to one chat by name first.
- Removing a chat that is not in the sender's group: refused, nothing changes.
- Two chats in different groups messaging each other: both groups become one, every member ends with the same id.
- A restart while letters are held: they are kept on the chats and go when Matt next writes.

---

### Task 1: Groups in the keeper

**Files:** Modify `app/src/base/types.rs` (Session: `pub group: String`, `pub held: Vec<String>`), `shared/types.ts` (`group?: string; held?: string[]`), `app/src/keeper/tell.rs`, `app/src/keeper/engines.rs` (window `say` releases), `app/src/keeper/actions.rs` (`group-limit` request), `app/src/keeper/mod.rs` (Keeper field `group_runs: HashMap<String, u32>`, routes for `leave` and `remove`). Test: `test/app/tell.mjs`.

**Produces:** keeper requests `tell {from,to,text}` (to may be `"group"`; answer `{to, held?: true}`), `leave {from}`, `remove {from, name}`, `group-limit {limit?}` → `{limit}`.

- [ ] Write the failing window checks in tell.mjs: three Claude chats A, B, C. A→B then C→A: all three saved with one equal non-empty `group`. A sends to `group`: B and C both receive it, and the letter says it went to the group. B `leave_group`: B's group empty, A and C keep theirs. A `remove_from_group` C: group ends for A and C (one left), C gets a note naming A. With `group-limit` 2 and a new group: the third agent message answers held, is saved in the target's `held`, and arrives after `bay.say` to any member.
- [ ] Run tell.mjs. Expected: FAIL on the group id.
- [ ] Implement in tell.rs: `join(a, b)` (merge into a's group, or a new id = a's session id), `members(group)`, the group letter (`[Message from "A" to the group with B and C, …]` and footer `…with to: "A", or to: "group" for everyone.]`), the pause (`limit` from groups.json, default 10), `leave`, `remove`, ending a one-member group. `list_chats` marks members of the caller's group.
- [ ] In engine_act: a `say` without `from` (from a window) resets the group's count and delivers every member's `held`. tell_chat passes `from`.
- [ ] Run tell.mjs and `cargo test --bin shellbay`. Expected: PASS.
- [ ] Commit.

### Task 2: The tools

**Files:** `app/src/keeper/tools.rs`, `app/src/keeper/launch.rs` (allowedTools adds `mcp__shellbay__leave_group,mcp__shellbay__remove_from_group`; its test). Test: tools.rs unit test, tell.mjs (already calls the tools).

- [ ] Extend `it_says_what_it_offers…` to expect the four tools, and launch's allowedTools test the new list. Run: FAIL.
- [ ] Add `leave_group` (no input) and `remove_from_group` (`name`), and say in `send_message` that `to: "group"` sends to everyone in its group. A held answer reads "Held: the group has sent N messages without Matt. It goes when he writes to one of you."
- [ ] Run cargo tests and tell.mjs. Expected: PASS. Commit.

### Task 3: The list and Settings

**Files:** `ui/Tree.tsx` (Links draws one lane per group touching each member's dot; Talking says `In a group with A and B`, plus `, waiting for you` when any member has held letters), `ui/pairs.ts` (pairs inside one group are left out), `ui/Settings.tsx` (line "Let agents in a group talk on their own" with options Without a limit / 5 / 10 / 20 / 50 messages). Test: `test/app/tell.mjs` list checks; `ui` unit test for pairs if present.

- [ ] Write the failing checks: after the group of three forms, the list shows one `.links path` and each row says "In a group with"; Settings shows the group line with 10 chosen.
- [ ] Run: FAIL. Implement. Run: PASS. `npx tsc --noEmit` clean. Commit.

### Finish

- [ ] Full suite (`npm test`, `npm run test:app`), final review, report. No release without Matt.
