# shellBay

![shellBay](resources/shellbay-slate.svg)

A Windows app that runs command-line agents (Claude, Codex, Copilot) and any other command in one window, and keeps them running when you close it. Written in Rust, with the window drawn by Windows' own WebView2.

**Sessions**

- They are grouped by project, with what each is doing: needs you, working, running, quiet, done. The top of the window has a tab for each session in the chosen project.
- Closing the window, or the app crashing, does not end a session. "Quit and end all sessions" in the tray menu does. A program with its own window that was started from a session stays open.
- A session closed by mistake can be undone for 10 seconds, and reopened later. Agents continue the same chat.
- A session or a whole project can be moved to its own window: drag it out of the list. Closing that window, or dragging it back onto the list, puts it back.
- The line above the terminal shows what you last asked for. "Read" shows the chat as a page.

**Beside the terminal**

- Files: the branch, changed lines, what the agent wants you to look at, and the files it is editing and reading. A click opens a file with the program Windows uses for it. A right-click chooses the program. Review shows the changes inside shellBay.
- Usage: what the chat holds and has used, what is left of your plan where the agent writes that down, and the processor and memory the session uses.

**History**

- Every Claude, Codex and Copilot chat on this PC, and every command run in shellBay, searchable by what was said.
- Timeline shows what was open at any time, and reopens it. Collections keep sets of sessions under a name.
- Claude deletes old chats. shellBay keeps a copy and puts it back when you continue one.
- Storage sets how long things are kept, and where. You are asked before the first cleanup.

**Live terminals** lists everything running, here and in other terminals. Drag a terminal by its title bar or tab onto the list to continue its chat here. A Claude that is busy is never interrupted.

**Servers** runs sessions and port forwards over Windows' own `ssh`, with the servers in your SSH settings. shellBay keeps no passwords or keys. Port forwards listen on this PC only, and connect again by themselves.

shellBay sends nothing over the internet itself.

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+K | Search sessions, chats and actions |
| Ctrl+Shift+H | History |
| Ctrl+Tab, Ctrl+Shift+Tab, Alt+Down, Alt+Up | Switch session |
| Ctrl+1 to 9 | Jump to a session |
| Ctrl+Shift+A | Next that needs you |
| Ctrl+Shift+N | New session |
| Ctrl+Shift+W | Close the session |
| Ctrl+Shift+T | Reopen the last closed |
| Ctrl+B | Collapse the list |
| Ctrl+C with a selection, Ctrl+V | Copy, paste |
| Shift+Enter | New line in an agent |
| Ctrl+= and Ctrl+- | Text size |

In the list: arrow keys move, Enter goes to the terminal, F2 renames, Delete closes. To change the shortcuts, press Ctrl+K and choose Change shortcuts. Changes apply the next time a window opens.

## Work on it

Needs Node 24, Rust with the MSVC tools, and Windows 11.

```
npm install
npm test             # the parts without a window
npm run test:app     # the real window, with real key presses
npm run build        # app/target/release/shellbay.exe
npm run installer    # the installer, in app/target/release/bundle/nsis
```

`npm run test:app` uses the debug build. Set `SHELLBAY_EXE` to try another one.

Set `SHELLBAY_HOME` to a temporary folder to try things without touching your own sessions, and `SHELLBAY_HISTORY=0` to leave your chats unread. Your sessions live in `%LOCALAPPDATA%\shellBay Rust\data`. This is apart from the earlier Electron version, so both can be installed and run at once.

One program has three parts, each a process of its own:

| Part | Where | What it does |
|---|---|---|
| Keeper | `app/src/keeper` | Owns the terminals and port forwards. Has no window. |
| History | `app/src/history` | Reads, searches and keeps past chats. If it fails, sessions go on. |
| Window | `app/src/window`, `ui` | Shows them, and can be closed or crash freely. |

They talk over private pipes (`app/src/base/wire.rs`).
