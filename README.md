<div align="center">

<img src="resources/shellbay-slate.svg" width="112" alt="">

# shellBay

**Run all your command line tools & agents in one window. See which one needs you, search everything they said and pick up where you left off after a restart.**

![shellBay with sessions grouped by project. A Claude session is asking to run the tests and is marked Needs you, and the files it is editing are on the right.](site/media/app.png)

![platform](https://img.shields.io/badge/platform-Windows%2011-3d5566)
![agents](https://img.shields.io/badge/agents-Claude%20·%20Codex%20·%20Copilot-d97757)
![built with](https://img.shields.io/badge/built%20with-Rust-8a5a44)
![license](https://img.shields.io/badge/license-MIT-3fa33f)

[Install](#install) · [A look around](#a-look-around) · [What it does](#what-it-does) · [Shortcuts](#shortcuts) · [Work on it](#work-on-it) · [Tour](https://mattgauzza.github.io/shellBay/)

</div>

shellBay is a Windows app that runs command-line agents (Claude, Codex, Copilot) and any other command, and keeps them running when you close it. It is written in Rust, with the window drawn by Windows' own WebView2.

## Why I built it

One night Windows restarted my PC. I had 20 terminals open, some for coding and some not. A few were only open as reminders. Stupid, I know. I decided that was the last time I'd lose that work.

I wanted one window for all my command line agents, grouped by project, where I can see what each one is doing. I also wanted history that works like it does in Chrome. I use Session Buddy for my browser tabs and I wanted the same thing for terminals, where I can search for an old session and open it again.

I looked for something that could do all that and nothing really fit my niche, so I built my own.

## Install

Download the installer from the [Releases page](https://github.com/mattgauzza/shellBay/releases/latest) and run it. It installs for your user only and doesn't ask for an administrator. The installer isn't code signed, so Windows may show "Windows protected your PC". Choose More info, then Run anyway.

shellBay looks for a newer version on GitHub when it starts and every ten minutes. When one is ready, a green arrow at the top of the window installs it. It always goes to the newest one, however many you missed. Your sessions keep running while it does.

## A look around

### A page for each project

What's open, the old sessions, the last commits and the commands from package.json, with a spot for a note to yourself.

![The page of a project, with its open sessions, old sessions, a note, commands and the last commits](site/media/project.png)

### Every terminal on your PC

Live terminals lists what's running, even if you started it somewhere else. Jump to its window or continue the chat in shellBay.

![Live terminals, with what runs in shellBay, in the background and in other terminals](site/media/live.png)

### Dev servers that agents leave running

They're listed under the agent that started them with their port. Read what one prints, open it in the browser or stop it.

![A server left running on port 4100, with what it printed and buttons to open or stop it](site/media/background.png)

### Servers

If your PC is low on memory, start the session on a server instead. shellBay shows which ones are online and how busy they are.

![Two servers, one online with its processor, memory and disk, and one offline](site/media/servers.png)

### Claude accounts

Choose which account a session uses when you start it.

<img src="site/media/account.png" width="460" alt="New session, with a list to choose the Claude account">

## What it does

**Home**

- Everything that runs in shellBay and in your other terminals, by project, with what each was last asked for. Below that are the projects you worked in lately.
- Agent activity shows how long each agent and account worked today and in the last 7 days, or how many tokens it used. Chats outside shellBay count too. Copilot doesn't write down its tokens.
- "Move chats into shellBay" moves Claude chats from other terminals here, and closes the windows that leaves empty.
- Right-click a folder in Explorer and choose "Open Project in shellBay" to go to that page. In Windows 11 it's under "Show more options". You can turn it off in Settings.
- The bell at the top lists what asked for you, finished or failed while you were looking at something else. A new version of shellBay shows up there too.

**Sessions**

- The list is by project, with the latest at the top. In a project, what needs you comes first, then what's working, then the latest. Each has what's open in shellBay, what's open in other terminals and the last few chats. More shows the rest of that project in History, and View more at the bottom shows every project.
- Click a project's name, in the list or in front of its tabs, for its own page. It has what's open, every previous session in it and buttons to start a new one. It also has the commands from package.json, what isn't committed yet, the last commits and a note you can write to yourself.
- Each session says what it is doing: needs you, working, running, quiet, done. The top of the window has a tab for each open session, project by project.
- Each project has a color, in its tabs and in the list. Choose another one in "Project settings" on its page. Claude, Codex and Copilot have a color each too, which you can change in Settings.
- The tabs of a project have a line under them in that color. The close button on the project's page closes all of its tabs, and asks first if something in them is still running.
- Agents and servers that a session started are under it in the list. Click the line above them to fold them away.
- When two Claude chats send each other messages, a line in the list joins them.
- Closing the window, or the app crashing, does not end a session. "Quit and end all sessions" in the tray menu does. A program with its own window that was started from a session stays open.
- New session finds a project as you type its name. "New project" picks another folder.
- A session closed by mistake can be undone for 10 seconds, and reopened later. Agents continue the same chat.
- A session or a whole project can be moved to its own window: drag it out of the list. "Put back", closing that window or dragging it by its tab onto the list or the tabs brings it back.
- To tell one agent about another session, drag that session onto the agent's terminal. It types a note with the session ID and where its transcript is, and you decide when to send it. You can also right-click a session and choose "Copy a note for another agent".
- The line above the terminal shows the last thing you said.
- "Chat" shows a Claude, Codex or Copilot session as messages with a box to type in, and "Terminal" goes back. A question from the agent shows up as buttons. You can have every agent open this way in Settings.
- In "Chat", type `/` for the agent's commands and skills, or `@` for files, folders and your other sessions. In Codex, `$` lists its skills. The plus button also changes the model and, in Claude, the permission mode.
- A page such as `/usage` opens inside the chat, and its arrow keys work there.
- Paste or drop pictures and files into the chat box. Each stands in your message where you put it, as `[image 1]`, `[csv 1]` or `[pdf 1]`. Pictures go to the agent as pictures and show above your message.
- A message sent while Codex is busy says when it's waiting in line.
- Claude and Codex chats have tools of shellBay's own. They can work web pages in the side panel, including lists, file fields and the page's errors. They can open a terminal, type in it, restart it and stop it, but only one they opened. They can also schedule a chat for later. Clicking, typing or uploading on a page and scheduling wait for your Allow, unless you let that chat work without asking. Turn any of them off in the "Tools" tab.
- Fork starts a new session from any message in a Claude or Codex chat. The first one stays as it is.
- In "Chat", each step opens to the command and what it printed. A message can be copied, read aloud with a Windows voice or pinned to the top of its chat. A side chat opens a copy of a Claude or Codex chat, so you can ask something and leave the first one as it was.
- When Codex or Copilot stops at a usage limit, shellBay tells it to continue once the limit resets. Claude does this by itself. You can turn it off for each one in Settings. Typing in the session cancels the wait.
- Other agents on this PC get a button too: Antigravity, Gemini, OpenCode, Aider, Qwen, Cursor, Crush, Kimi, Droid and Auggie. They run like any other command, so shellBay doesn't know when one needs you.

**Beta program**

Features that are still being tried out are in **Settings**, under **Beta program**. Each is off until you turn it on, and it can change or go away.

**Beta: Adaptive Agent Language (AAL)**

Until you turn it on, nothing is counted, learned or shortened. Turning it off again stops it for all chats.

With it on, its switches appear under it in **Settings**. You set each once, and it applies to all your agents and chats. The counts are in the **Usage** tab of a local Claude or Codex chat. It starts with **Send shorter messages** on, which is live mode. Turning that off is shadow mode: delivery stays verbatim while formats are compared. **Pause everything** stops both comparison and compression.

- Enable **Ask agents to be brief** for new agent sessions across all projects. This experimental option replaces the send_message tool description while live mode is active. The agent writes directly, without an extra model call. Check IDs and instructions before acting. Existing tool lists can remain cached after a setting changes.
- **Measure my prompts** is a separate opt-in for all local engine chats, up to 256 at once. Each chat is counted apart. Compare a plain text draft in Usage with **Check current draft**. **Use in draft** replaces the text for review without sending it. Suggestions can change meaning, even when the key allows exact reconstruction. Check the draft before sending.
- The prompt experiment estimates o200k_base tokens after a message is accepted. It includes inline key costs and separates reversible repetition from suggested wording edits. It skips inputs above 16 KiB. Counts are local estimates. The experiment never trains agent vocabulary from your prompts. Existing draft and chat history are unaffected.
- **Find similar prompts** is a separate, optional recall feature within that experiment. With it on, up to 32 eligible short prompts of each chat are kept as plain text in memory, and only compared within that chat. Avoid sensitive data. Simple filters miss unlabeled secrets. Turning off comparison clears these texts. Turning off measurement or the beta, closing or deleting the chat, switching project folders, or restarting the keeper also clears the counts and texts. The switches keep your choice.
- The **Find similar prompts** button passes the draft and eligible history through standard input to the local Empirical Python helper only on request. It uses a cached MiniLM model and makes no network requests. It can return opposite instructions. It never edits a draft or counts savings. No prompts or embeddings are saved by the comparison worker. Run `empirical aal setup` with the optional Empirical CLI preview, Python, torch, transformers and a cached sentence-transformers/all-MiniLM-L6-v2 safetensors model. The check does not download dependencies. The rest of AAL works without this feature.
- **Average message to a group** counts estimated tokens per recipient delivery, excluding routing instructions. It combines all writing styles for the day. It cannot tell how long a message would otherwise have been.
- Live AAL learns recurring sender, audience and folder combinations separately for each receiving engine run. It can shorten repeated reply instructions. In a list of simple field/value records it can abbreviate a familiar long label appearing at least three times. The definition travels with the message. The reader restores the label when displaying the chat.
- Every candidate must reconstruct the original exactly and use fewer o200k_base tokens including its definition. First encounters, uncertain formats and unavailable tokenization fall back to full messages. Human input and ordinary agent replies bypass compression. The field learner stays in memory and clears on mode changes.
- **Connect Empirical** under Settings → Beta program opens sign-in or signup in the browser. Basic compression stays free. Learning and shortcut tools require Empirical Starter or higher. Trials and billing grace periods follow Empirical's plan rules. Choose **View plans** to upgrade, then **Check plan** to refresh. Learning remains opt-in and requires live mode and concise handoffs.
- The browser flow uses the Empirical CLI OAuth client with PKCE and a temporary loopback callback. Shell Bay exchanges the read-scoped token for a device key limited to AAL, then discards the OAuth token without reading memories. Windows protects the device key for the current user. Keys expire after 90 days and the newest 12 per account remain valid. **Disconnect** deletes the local key, attempts server revocation and switches off learning and agent tools. Previously saved local vocabulary remains on disk.
- Shell Bay checks access at startup and during use. A successful check lasts up to 15 minutes, including while offline. A confirmed downgrade stops vocabulary use immediately. Reconnect if the device key expires. Without access, send full words.
- The background installer downloads the verified learning worker from Empirical after plan approval. It installs under `empirical-runtime` in the shellBay data folder and downloads a private Windows x64 Node.js runtime if needed. No global CLI install or plugin changes are required. The optional prompt similarity model has separate requirements.
- When enabled, Shell Bay passes outgoing local agent messages to the worker over standard input in the background. Project root and working folder determine the vocabulary. Chats in the same folder share learned phrases. The updated worker skips lines containing file paths or code and fenced blocks while learning from separate prose. Credential markers exclude the whole message. The worker stores candidate hashes and up to 32 promoted phrases per folder in the shellBay data folder under `empirical-aal`. Phrases can contain private content. Turning the option off stops new learning and leaves stored terms on disk.
- **Give agents shortcut tools** is off by default. Enable learning first and leave chat tools on. Start a fresh local chat after enabling it so the agent gets the updated tool list. Turning off AAL, learning, live mode, concise handoffs, chat tools or this option blocks calls even from a cached list.
- `aal_lookup` resolves one code in the caller's working folder. Pass `help` as the code to load the [handoff skill](skills/aal/SKILL.md). `aal_define` returns an immediate code for an exact neutral label of 5–10 words. Up to 32 temporary definitions per working folder stay in keeper memory until learned, muted, or the last chat with permission closes. Defining a label does not train it. `aal_feedback` mutes a code for the entire working folder. Restarting the keeper clears temporary definitions and mutes.
- The three compact JSON tool schemas together measure about 147 o200k tokens. The optional skill adds about 129. Usage estimates exclude tool schemas, calls and results. For occasional handoffs, ordinary words may cost less.
- A phrase needs three separate sends before promotion. Later sends can teach one shortcut at a time through the tool receipt. Use `empirical aal status` or `empirical aal lookup <code>` in the working folder. A chat can use a shortcut after receiving its definition through a hint, definition or lookup. Closing or deleting a chat clears its shortcut permissions across folders. Unknown codes require a retry in full words. Shell Bay expands codes before delivery and includes an inline key only if the complete message is shorter and round trips exactly. Existing chats can keep using full words.
- Sender estimates compare code use with the expanded wording and deduct hint text. They reset when the keeper restarts. Limitations include token estimates, no proof of provider quota savings, and no automatic conversion of arbitrary user messages. For the isolated paid-access test, build debug binaries with `cargo build --manifest-path app/Cargo.toml --bins --features aal-fixture`, set `SHELLBAY_TEST_AAL_WORKER` to the Empirical server build’s `dist/aal/worker.js`, install the CLI with the read-only AAL commands, and run `npm run test:app -- aal-connect aal-vocabulary`. The loopback fixture is excluded from release builds. The optional `node test/app/aal-subscription.mjs claude --use-subscription --vocabulary` and corresponding codex command use real quota with isolated fictional chats. Add `--define` to the vocabulary test to start without training sends.
- **Tokens saved** is the message-text difference of live compressed deliveries. The vocabulary-only figure is the portion saved compared with sending the full wording with the same shortened reply instructions. What could have been saved while sending was off is shown apart from it. Both providers use the same tokenizer estimate. These figures do not establish subscription savings, response quality or end-to-end speed.
- Daily totals use UTC. The keeper stores up to 30 days of local counts and plan readings by provider and configured account in `aal-shadow.json`. It excludes message text and learned labels. Plan readings include other account activity and require a provider percentage and reset time.

**After a power cut or a Windows update**

- A chat that something else ended while shellBay was open comes back by itself. One that stopped is dimmed, and any key continues it.
- The chats and shells that were open in shellBay come back by themselves. Commands wait for you. You can turn this off in Settings.
- For the rest, shellBay lists what was open, by project, with the last thing you asked and which ones were still working. Untick what you don't need and reopen the rest.
- That includes terminals outside shellBay, with or without an agent in them, as long as shellBay was running too. It can open when Windows starts.
- Reopening continues the chat. It doesn't start the work again by itself, so tell the agent to go on.
- A plain terminal opens again in its folder, with the command that ran in it typed in. Press Enter to run it. Windows only knows the folder PowerShell started in, so after a `cd` it can be the wrong one. Passwords and keys in a command are left out of what is kept.
- Claude says which chat it has open. For Codex and Copilot it's the latest chat in that folder, which can be the wrong one if you run two there.

**Beside the terminal**

- Drag the edge of the panel to make it wider. A double click makes it wide and back.
- Running: servers and other programs an agent left running in the project, with their ports. You can open or stop each one. They are in the list and on the page of the project too.
- Files: what the agent made or wants you to look at comes first, marked until you open it. Below that are the files it changed and read. A click opens a file with the program Windows uses for it, the folder button opens it in Explorer and a right-click has every program you can open it with. Review shows the changes inside shellBay.
- A command that an agent runs for more than 10 seconds is in the list too, and so is a server or a long job it left running, under the agent that started it. If that isn't known it's under the project. Click it to see what it prints, open it in the browser or stop it.
- With more than one Claude account you pick which one a session uses, and the bar above the terminal shows who it's signed in as.
- Agents: the agents a Claude or Codex chat started, each under the one that started it, with what it is doing. A click shows what it said and did. The ones still working are also under their session in the list. Copilot doesn't write these down.
- Usage: the plan limits of every agent account, what the chat holds and has used, and the processor and memory the session uses. Plan limits are kept once per account, in `plans.json` in shellBay's data folder. When any chat hears new numbers, every chat in every project shows them. Under the message box, one ring shows how full the chat is, when the agent says how much fits, and one shows the plan.

**More than one Claude account**

- New session has a list of accounts and can add one. Each has its own sign-in, settings and chats, in a folder such as `.claude-work` beside `.claude`.
- Accounts you set up yourself with `CLAUDE_CONFIG_DIR` are found when their folder is named that way. A chat always continues in the account it belongs to.

**Schedule**

- Give Claude, Codex, Copilot or any command something to do at set times. It can repeat every day, on the days you choose or every hour, or run once.
- Each run opens as a session in its project and takes the place of the last one. If the last one is still working or waiting for you, the new one is skipped.
- If the agent asks for permission it waits until you answer. Claude also asks once whether you trust a folder it hasn't worked in.
- Windows keeps the time, so a task runs while you're signed in even when shellBay is closed. One that was missed runs as soon as it can.
- Scripts that are already in Windows' Task Scheduler are listed too, with when they last ran and which ones start an agent. You can run them or turn them off there.

**History**

- Every Claude, Codex and Copilot chat on this PC, and every command run in shellBay, searchable by what was said.
- Timeline shows what was open at any time, and reopens it. Collections keep sets of sessions under a name.
- Claude deletes old chats. shellBay keeps a copy and puts it back when you continue one.
- Storage sets how long things are kept, and where. You are asked before the first cleanup.

**Live terminals** lists everything running, here and in other terminals. Drag a terminal by its title bar or tab onto the list to continue its chat here. A Claude that is busy is never interrupted. Click a chat that's open elsewhere to watch it without moving it.

**Servers** runs sessions and port forwards over Windows' own `ssh`, with the servers in your SSH settings. shellBay keeps no passwords or keys. Port forwards listen on this PC only, and connect again by themselves. While the Servers page is on screen, shellBay signs in to each server once a minute to show whether it's online and its processor, memory, disk, temperature and uptime. That needs a key. A server that wants a password is asked once and then left alone.

There is no account and no analytics. Apart from your own servers, the only thing shellBay itself asks the internet for is a newer version of itself. Removing shellBay ends its sessions and leaves your history in place.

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
| Ctrl+Shift+Home, Ctrl+Shift+End | Top, bottom of the terminal |
| Ctrl+= and Ctrl+- | Size of everything, or of the text in a terminal while you're in one |

In the list: arrow keys move, Enter goes to the terminal, F2 renames, Delete closes. To change the shortcuts, press Ctrl+K and choose Change shortcuts. Changes apply the next time a window opens.

## Work on it

Needs Node 24, Rust with the MSVC tools, and Windows 11.

```
npm install
npm test             # the parts without a window
npm run test:app     # the real window, kept out of sight, with real key presses
npm run test:seen    # the tests that open windows of other programs
npm run build        # app/target/release/shellbay.exe, with no installer
npm run installer    # the installer, in app/target/release/bundle/nsis
```

`npm run test:app` uses the debug build. Set `SHELLBAY_EXE` to try another one.

Set `SHELLBAY_HOME` to a temporary folder to try things without touching your own sessions, and `SHELLBAY_HISTORY=0` to leave your chats unread. Your own sessions and history are in `%LOCALAPPDATA%\shellBay data`.

One program has three parts, each a process of its own:

| Part | Where | What it does |
|---|---|---|
| Keeper | `app/src/keeper` | Owns the terminals and port forwards. Has no window. An installed one runs from a copy in the data folder, so an update can replace the program while sessions go on. PowerShell 7 from the Microsoft Store is copied there too (about 300 MB), because Windows can end all Store PowerShells at once. |
| History | `app/src/history` | Reads, searches and keeps past chats. If it fails, sessions go on. |
| Window | `app/src/window`, `ui` | Shows them, and can be closed or crash freely. |

They talk over private pipes (`app/src/base/wire.rs`).

`node scripts/shots.mjs` takes the pictures for this page and the landing page in `site/`, with made-up projects.

## License

[MIT](LICENSE). [THIRD-PARTY.md](THIRD-PARTY.md) lists what comes from others. Contributions are welcome, and [CONTRIBUTING.md](CONTRIBUTING.md) says how. If shellBay is useful to you, you can [chip in on Ko-fi](https://ko-fi.com/mattgauzza).
