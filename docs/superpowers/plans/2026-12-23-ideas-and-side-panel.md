# Ideas, terminal tabs and the side panel's tabs: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** An Ideas tab per chat for messages built and queued for later, a tab for terminals the chat opened, and side panel tabs that scroll instead of crowding.

**Architecture:** Ideas live in a store in the window (`ui/ideas.ts`), saved in localStorage like the box's drafts, keyed by session id. Sending goes through the postbox's `sayToEngine`, so an idea goes the way a typed message does, pictures and files included, and an asleep chat wakes. A watcher in App sends the first queued idea of a chat when it is free (done or idle, not asking), for chats that are not on screen too. Terminal tabs read the terminal's text from the keeper. The tab row copies the top tab strip.

**Spec:** docs/superpowers/specs/2026-12-23-ideas-and-side-panel-design.md

## Global Constraints

- Ideas are only for chats that run as an engine (shellBay hands them the message); the tab is not shown for a chat in its terminal.
- What an idea sends is its text as typed, with tags turned into files exactly as the box does.
- A sent idea leaves the list. One queued idea per turn.
- Buttons say what they do: Send, Queue, Unqueue, Delete, New idea, Open, Close.

## Review Focus

- A queued idea while the agent asks a question (needs-you): it waits.
- Two ideas queued and the agent finishes twice quickly: each goes once, in order.
- An idea with a pasted picture: the picture reaches the agent like one pasted in the box.
- A restart with ideas in the list: they are still there.
- The side panel narrow with five or more tabs: none overlap; the chosen one is in view.

---

### Task 1: The tab row scrolls
Files: `ui/FilesPanel.tsx` (the `.views` row), `ui/style.css`. Test: `test/app/files.mjs` or the window test that opens the side panel: with the panel at its narrowest, no two tab buttons overlap, and the row scrolls.

### Task 2: Ideas
Files: create `ui/ideas.ts` (store: `useIdeas(id)`, `addIdea`, `changeIdea`, `removeIdea`, `moveIdea`, `queueIdea`, `sendIdea(s, idea)`, `useIdeaQueue(sessions)`, last-typed tracking for quotes), `ui/Ideas.tsx` (the tab: list of editors with tags, paste/drop, Send/Queue/Delete, drag), `ui/keep.ts` (keepOne moved out of Chat.tsx), `ui/postbox.ts` (export `sayToEngine`), `ui/Chat.tsx` (quote goes to the last idea typed in), `ui/FilesPanel.tsx` (tab "Ideas N"), `ui/App.tsx` (watcher). Test: `test/app/engine.mjs`: make two ideas, queue both, Send one: SAID has it and it left the list; the queued one goes when the turn ends, then the next; an idea survives a reload of the window.

### Task 3: Terminal tabs
Files: `ui/FilesPanel.tsx` (a tab for terminals with `openedBy` = this session), `ui/TerminalPeek.tsx` (output from `bay.ask('screen')` every second, Open, Close). Test: `test/app/tell.mjs` terminal test: after open_terminal, the chat's side panel has a "Preview" tab showing "server on 4173".

### Finish
Full suite, review, report. No release without Matt.
