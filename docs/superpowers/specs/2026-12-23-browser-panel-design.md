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

**Approvals.** `browser_open`, `browser_read`, `browser_screenshot` and `browser_tabs` are always allowed. `browser_click` and `browser_type` are allowed only when the chat's permission setting lets it edit without asking. Otherwise they go through the agent's own approval prompt (Claude's permission request, Codex's approval request), which shellBay already shows.

Each tool answers in plain words when it can't do something. For example: "The Browser tab isn't open. Opening it." Or: "This profile doesn't have shellBay on. Ask the person to add it." Pages and files the agent opens from the chat's folder use `file:///` URLs.

**Codex.** The same tools reach Codex through shellBay's MCP server, as the other shellBay tools already do. "Every agent" means every chat shellBay gives its tools to: Claude and Codex today. *(My call.)*

**The setting.** "Browser tab" in shellBay's settings, off by default. With it off, there's no Browser tab and no browser tools, and nothing is registered with Chrome. Turning it on registers the host and the extension.

## Not in this

- Firefox, Edge or other browsers.
- Controlling Chrome without the extension.
- Recording the agent's browsing as video.
- Running the browser hidden (headless).

## Left to the builder

- The exact host-to-keeper messages, and the pipe name.
- How element numbers in `browser_read` are made and kept stable between calls.
- Where the extension's start page and icon live, and their look (shellBay's palette).
- How the window process watches for the panel rect. It probably sends the rect from React on resize, plus a timer for window moves.
- Tests:
  - Unit tests for reading `Local State` and for the host message framing.
  - Window tests with a fake host that answers like the extension.
  - Tests must never open Matt's real Chrome or read his profiles. Point them at a test `Local State` file through an environment variable.
