# Idle sessions sleep, and wake as they were

Date: 2026-12-22. Asked for by Matt; design approved in conversation ("1 - yes", 30 minutes default).

## Why

Matt's shellBay ran 145 processes using 5.6 GB: 26 live sessions, 23 of them idle, each Claude
110 to 350 MB and each Codex about 80 MB, two of them carrying 10 or more shells and servers their
agent started. Idle sessions should stop using memory, and come back exactly as they were when
they are wanted again.

## Goals

- A local Claude or Codex session that has been idle for a set time is put to sleep: its agent and
  every program under it end, and the row stays in the sidebar as Asleep, with its title and note.
- Waking it (opening it in the window, or sending it a message from anywhere) brings back the
  programs that were serving a port, on the same ports and in the same folders, then the chat on
  the same conversation.
- shellBay knows whether a session's programs are really doing anything, and for how long they
  have not: the sidebar's program rows say "Active" or "Idle for 2 h".

## Non-goals

- Plain terminals, programs started outside an agent, Copilot and other agents, remote (ssh)
  sessions: never put to sleep.
- Programs that served no port are not brought back (finished scripts, leftover shells, sleep
  loops; restarting them could repeat a build or a send).
- What a program held only in memory is not kept: a restarted server starts fresh.

## Anti-goals (a failure even if it works)

- A session that is working, waiting on the person, or open on screen goes to sleep.
- A server someone is using (open connections, or CPU in use) is stopped.
- A chat that wakes on a different conversation, or with a lost message.

## The rules

A session is put to sleep when all of these hold:
1. It is local, its agent is Claude or Codex, and it has a saved chat it can resume (started and
   chat id).
2. Its status is done or idle, and has been for the set time (its quiet time: no output for a
   terminal, no event for an engine).
3. It is not the session open on screen in any window.
4. Every program under it has been idle for at least the set time: its CPU time has not grown and
   it has had no open connections (established TCP) on its ports.
5. The setting is not Off.

The set time is a setting: Off, 15 minutes, 30 minutes (default), 1 hour, 4 hours. Tests set it in
milliseconds with SHELLBAY_SLEEP_MS.

## How it works

Activity. A small tracker (base/activity.rs) is fed samples: per process, total CPU time and open
connection count. It keeps, per process, the last time either changed. The keeper samples every
minute (cheap: one process snapshot, one TCP table); the window's program list keeps its own
tracker to show "Active" / "Idle for N". win::ports() moves from the listener table to the full
TCP table so established connections can be counted per owning process.

Sleeping. The keeper saves, on the session, each program under it that serves a port: the command
as the agent typed it, its folder, its ports (background::list already finds all three). Then it
ends the session's agent and programs without marking it failed, and sets status Asleep (a new
status) with the saved programs in a new session field. Sessions that are asleep survive a keeper
restart like any other row.

Waking. Asked by: attach from a window that shows it, say/answer from anywhere, or reopen. The
keeper starts each saved program hidden, in its folder, with SHELLBAY_SESSION set so it is listed
under the session again; then starts the agent on the same chat (engine: resume; terminal: the
agent's resume command). A program whose port is taken, or that ends at once, is reported in the
session's note ("Could not bring back python -m http.server 8471: the port is in use") and the
chat still wakes.

## Approaches considered

1. Keeper decides and sleeps (chosen): the keeper owns the processes and the session state, so
   sleeping and waking are one place, and it works with no window open.
2. The window decides and asks the keeper: simpler sampling (the window already lists programs),
   but nothing sleeps while no window is open, which is when most sessions sit idle.
3. Suspend the processes (Windows can freeze a process) instead of ending them: keeps memory
   paged in, frees nothing that matters, and frozen servers time out their clients.

## Left to the builder

Exact names, the shape of the saved-program field, how the sidebar shows Asleep (status text and
colour in the existing style), the settings control (next to the other session settings).
