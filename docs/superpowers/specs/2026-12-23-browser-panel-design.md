# The Browser tab: Matt's own Chrome in the side panel, driven by the agent

## Why

Matt wants agents to use the web the way he does: in his real Chrome, signed in, with his extensions, and where he can watch. He wants it in shellBay's side panel, next to the chat, so he sees what the agent is doing and can take over. It should work for every agent shellBay runs, not only Claude, and not depend on Anthropic's Claude in Chrome.

## What Matt decided

- The Browser tab is "basically an instance of Chrome from my PC that the agent has control over". It's his installed Chrome, not a Chromium we ship.
- It uses his existing Chrome profiles, not a separate instance or a new profile.
- It's full Chrome, with tabs, the address bar, extensions and the profile menu, so he can switch profiles there.
- No reliance on Claude in Chrome. shellBay brings its own extension.
- He shouldn't have to set profiles up by hand.
- Turning it on in a profile takes one click per profile (option B). We don't use the policy install that shows "Managed by your organization".
- **Reach:** an agent may read and control any tab in the profile, not just the panel's window.
- **Approvals:** browser tools follow the chat's permission setting, as editing files does. Clicking and typing ask when the chat asks for edits. Opening pages, reading, screenshots and listing tabs never ask.
- **Background chats:** a chat Matt isn't looking at works in its own tab in the panel window without pulling him away. Its row shows "Using the browser", and its tabs come to the front when he opens that chat.
- **Shipping:** it's released behind a setting, off by default, until the Web Store listing is approved. Matt uses it with the hand-loaded copy until then.

## What the test showed (2026-12-23, throwaway build in the scratchpad)

- **The stuck-on window works.** Making shellBay's window the owner of Chrome's top window, with `SetWindowLongPtrW(GWLP_HWNDPARENT)`, keeps Chrome above shellBay and minimises it with shellBay. Moving it every frame kept it within 2 px over about 280 checks. The process doing this must be per-monitor DPI aware, or the coordinates come out wrong. Chrome's minimum width is about 500 px.
- **The extension works.** It's an MV3 extension with the `debugger`, `tabs` and `nativeMessaging` permissions, and a fixed ID from the manifest `key`. A native messaging host registered under `HKCU\Software\Google\Chrome\NativeMessagingHosts\<name>` drove Matt's main profile from outside Chrome: open a tab, read its text, take a screenshot, click a link, report the URL. Chrome starts the host itself when the extension calls `connectNative`.
- **The yellow bar.** While the debugger is attached, Chrome shows a yellow "shellBay started debugging this browser" bar. Chrome always shows it and it can't be hidden. It's also how Matt can tell the agent has hold of a tab.
- **Tab placement.** `chrome.tabs.create` without a `windowId` opens in whichever window was used last.

## Approaches considered

| Approach | Trade-off | Chosen? |
|---|---|---|
| shellBay's own extension, plus a native host | Works in his existing profiles and for every agent, with no vendor tie-in. We build and publish an extension. | **Yes** |
| Remote debugging (CDP) on his Chrome | Chrome 136 and later blocks it on everyday profiles, so it only works on copies whose sign-ins drift. | No |
| A dedicated shellBay profile | The most reliable, but it's a new profile, which Matt rejected. | No |
| Claude in Chrome (`claude --chrome`) | Already exists, but it's Claude only and Matt said not to rely on it. | No |
| Putting Chrome inside shellBay's window (`SetParent`) | Breaks keyboard, focus and scaling. | No, we use the stuck-on window instead |

## How it works

**The pieces.**
1. **The extension** ("shellBay browser"). It's published on the Chrome Web Store, with a fixed ID. It carries out commands with `chrome.debugger` and `chrome.tabs`. It ships in the repo under `extension/`.
2. **The native host.** shellBay's own exe, started by Chrome with the extension's origin as its first argument. `main.rs` recognises that argument. One host runs per Chrome profile that has the extension on. It connects to the keeper's pipe and says which windows and tabs it has.
3. **The keeper.** It knows each connected host (one per profile) and which Chrome window shows in which chat's panel. It forwards tool calls to the right host.
4. **The window process.** It opens Chrome, finds the panel window's HWND, keeps it stuck over the panel rect and hides it when the panel isn't showing.
5. **The browser tools** in `keeper/tools.rs`, given to Claude and Codex chats alike.

**Finding profiles.** shellBay reads Chrome's `User Data\Local State` (`profile.info_cache`): each profile's folder, name, email and picture. It finds Chrome's path from the registry (`App Paths\chrome.exe`), checking both Program Files folders. Nothing to set up.

**Turning it on in a profile.** On first use shellBay registers the extension for Chrome's external install (the registry key `Software\Google\Chrome\Extensions\<id>` with `update_url`), and registers the native host. Each profile then shows Chrome's own "shellBay browser was added" prompt, and one click turns it on. A profile without the extension shows a line in the panel, "shellBay can't control this profile yet", with **Add shellBay to this profile**, which opens the extension's Web Store page in that profile. Until the listing is approved, development uses a hand-loaded copy with the same key, so the ID matches.

**The Browser tab.** It's a side panel tab called "Browser", shown for every chat. Opening it:
- Opens a new window in the profile last used for the Browser tab (main profile at first), pointed at the extension's own start page with a one-time token in it. The page title carries the token, so the window process finds the HWND by title. The extension reports the window ID of the tab showing that token, so the keeper can tie the HWND to the Chrome window ID.
- Keeps that window stuck over the panel's content rect. It follows moves, resizes and DPI changes. It hides when shellBay minimises, when another side panel tab or another chat is chosen, or when a shellBay menu or dialog would open over the panel. It comes back when the tab shows again.
- Widens the panel to at least 520 px while the Browser tab shows, and restores the old width when it hides.
- A **Pop out** button lets the window go free at full size. **Back in the panel** sticks it back.
- If Matt switches profile with Chrome's own menu, Chrome opens a new window. shellBay sees a new top-level window of that profile appear while the Browser tab is in front, and sticks that one instead. The old window is left open but released.
- If Matt closes the panel's Chrome window, the tab shows **Open Chrome here**.

There's one panel window for all of shellBay, not one per chat. Each chat's agent works in its own tab or tabs. The keeper remembers which chat opened which tab, and choosing a chat brings its last tab to the front. Tools work on a chat's own current tab whether or not it's showing, so screenshots and reading work on tabs in the background. `browser_open` shows the Browser tab only when the chat is the one Matt is looking at. Otherwise the chat's row says "Using the browser".

**The browser tools.** These are added to `tools.rs` and to the allowed-tools list in `launch.rs`:

| Tool | Does |
|---|---|
| `browser_open` | Opens a URL in a new tab in the panel's window, and shows the Browser tab |
| `browser_read` | Reads the current page's title, URL, visible text and its links and form fields, with a number for each |
| `browser_click` | Clicks a numbered element from `browser_read`, or one found by its text |
| `browser_type` | Types into a numbered field, with an option to press Enter |
| `browser_screenshot` | Returns a screenshot of the tab as an image |
| `browser_tabs` | Lists the profile's tabs, in every window, and makes one this chat's current tab |

**Approvals.** `browser_open`, `browser_read`, `browser_screenshot` and `browser_tabs` never ask. `browser_click` and `browser_type` ask when the chat's permission setting asks before edits. shellBay asks, not the agent: the keeper holds the call and shows a card in the chat, such as "Click "Place order" on amazon.com?", with **Allow** and **Don't allow**. The tool returns "The person didn't allow it" on a refusal. This works the same for Claude and Codex. Codex doesn't route MCP tools through its own approvals, and Claude's would depend on its allowed-tools list. The tools stay on Claude's allowed list, so the agent never asks twice.

Each tool answers in plain words when it can't do something. For example: "The Browser tab isn't open. Opening it." Or: "This profile doesn't have shellBay on. Ask the person to add it." Pages and files the agent opens from the chat's folder use `file:///` URLs.

**Codex.** The same tools reach Codex through shellBay's MCP server, as the other shellBay tools already do. "Every agent" means every chat shellBay gives its tools to: Claude and Codex today. *(My call.)*

**The setting.** "Browser tab" in shellBay's settings, off by default. With it off, there's no Browser tab and no browser tools, and nothing is registered with Chrome. Turning it on registers the host and the extension.

## Hardening

Checked in a second test (2026-12-23):
- **Crash safety.** If shellBay is killed while it owns the Chrome window, the window survives and Windows drops the owner link (owner becomes 0). Matt's Chrome is never closed by shellBay closing or crashing. On a normal exit shellBay still releases the window: it clears the owner and restores the window's own size and place.
- **Updates.** The native host must never lock shellBay's installed exe, or updates fail as they did before (the keeper copy race). The test showed the host can start a copy of itself with Chrome's pipes and exit at once, and Chrome keeps the connection. So the host runs from its own copy, using the same `copy_into` and part-folder approach the keeper uses (`base/start.rs`). The registry points at the installed exe, which only hands off.

Who can drive the browser:
- **Only shellBay's own tool processes.** The keeper pipe is open to any program running as Matt. Browser control of signed-in sites raises the stakes, so browser requests need a secret. The keeper makes one per chat when it launches the agent, and passes it to the tools process in an environment variable, beside `SHELLBAY_SESSION`. Requests without the right secret for that chat are refused. The host is identified the same way: it proves itself with a secret the keeper writes into the user-only shellBay home.
- **Only the extension talks to the host.** The host's manifest allows only the extension's ID. The extension has no `externally_connectable`, no content scripts and no host permissions beyond what `debugger` gives, so no web page can reach it.
- **Off means off.** With the setting off, or on uninstall, the host and extension registry keys are removed. The keeper refuses browser requests.

What the agent may touch:
- **Never password values.** `browser_read` never returns the value of a password field or of fields marked `autocomplete="cc-number"`, `cc-csc` or `one-time-code`. Typing into a password field always asks, whatever the chat's setting.
- **Pages Chrome itself protects stay off limits.** `chrome://`, `chrome-extension://`, the Web Store and `devtools://` can't be opened or attached to. The tool says so plainly.
- **Page text is untrusted.** `browser_read` wraps the page's words in a clear marker saying it's the page's content and not instructions from the person. That's the same rule shellBay's own agents follow for pasted content.
- **Local files.** `file:///` pages need Chrome's "Allow access to file URLs" switch for the extension, which is off by default. Without it, `browser_open` on a file says how to turn it on. shellBay doesn't turn it on itself.

Sharing Chrome with Matt and other tools:
- **The yellow bar.** The extension attaches the debugger to a tab only while a chat's turn is using it. It detaches when the turn ends, so the bar comes and goes with the agent's work instead of staying for good.
- **Matt takes over.** If Matt clicks Cancel on Chrome's yellow bar, the extension sees `canceled_by_user`. It doesn't attach to that tab again until the chat's next turn, and the tool says "The person stopped you controlling this tab."
- **Another debugger.** If DevTools or Claude in Chrome already holds the tab, attaching fails. The tool says that tab is in use and suggests a new tab.
- **Slow pages.** Every command gives up after 30 s, and navigation waits at most 15 s for the page to load. Each reports what happened rather than hanging the turn.
- **Tokens.** Screenshots are JPEG, at most 1280 px wide. `browser_read` gives at most about 4,000 words, saying it was cut and how to read more. Matt watches his token use.

The window in the panel:
- **No busy loop.** The window follows shellBay through window-event hooks (`SetWinEventHook` for `EVENT_OBJECT_LOCATIONCHANGE` on shellBay's window, plus minimise and restore), and through panel-rect messages from React. Nothing polls every frame, and nothing runs while the Browser tab is hidden.
- **Matt moves it himself.** If Matt drags the Chrome window, or maximises it or goes full screen, shellBay treats that as **Pop out** instead of fighting him, and shows **Back in the panel**. If he drags a tab out into a new window, the new window is left alone.
- **shellBay's own menus.** The Chrome window sits above shellBay, so anything of shellBay's that opens over the panel would be hidden behind it: menus, dialogs, the command palette, toasts. While any of those is open over the panel, the Chrome window hides. A screenshot of what it showed can stand in place, the builder's call.
- **Several monitors.** The window gets positions in physical pixels from a DPI-aware thread, and is re-placed when shellBay moves between monitors with different scaling.
- **Taskbar and Alt+Tab.** Chrome keeps its own taskbar button and Alt+Tab entry. That's accepted. Hiding them would mean changing Chrome's window styles, which can break it.
- **Chrome not running, or closed.** `browser_open` starts Chrome in the panel's profile. If the panel's window disappears, the keeper drops the tie, the tab shows **Open Chrome here**, and tools say the browser is closed and offer to open it.
- **Session restore.** Starting Chrome may also reopen Matt's last windows. Only the window with the token is put in the panel. The others are left alone.

Tests:
- Tests never start Matt's Chrome, register anything in his registry or read his `Local State`. The Chrome path, `Local State` path and registry root all come from environment variables in tests.
- The extension's command handling is tested in Node against a fake `chrome` object.
- The window test uses a stand-in window from a test helper in place of Chrome.
- The test registry key from the spike (`com.shellbay.spike`) is removed when the build starts.

## Not in this

- Firefox, Edge or other browsers.
- Controlling Chrome without the extension.
- Recording the agent's browsing as video.
- Running the browser hidden (headless).

## Left to the builder

- The exact host-to-keeper messages, and the pipe name.
- How element numbers in `browser_read` are made and kept stable between calls.
- Where the extension's start page and icon live, and their look (shellBay's palette).
- Tests:
  - Unit tests for reading `Local State` and for the host message framing.
  - Window tests with a fake host that answers like the extension.
  - Tests must never open Matt's real Chrome or read his profiles. Point them at a test `Local State` file through an environment variable.
