# The Browser tab, take two: a browser built into shellBay

Replaces the "How it works" part of `2026-12-23-browser-panel-design.md`. Its tools, approvals, background chats and the rules about what agents may touch still hold, except where this says otherwise.

## Why the change

The first build kept Matt's own Chrome window lined up over the side panel. In the live check with his real Chrome it worked, but it felt like a separate window stuck on top: it trailed shellBay, Chrome moved it on its own when he switched profile, and it showed in Alt+Tab. Matt: "it's not a fully in app feel we're looking for it feels like a hacky crap". He chose a browser built into shellBay, and accepted that it can't use his Chrome profiles.

## What Matt decided

- The Browser tab is a browser built into shellBay, inside its window, that agents control.
- It doesn't use his Chrome profiles. It keeps its own logins: he signs in once per site and it remembers.

## Approaches considered (2026-12-24)

| Approach | Trade-off | Chosen? |
|---|---|---|
| Built-in browser (WebView2, which shellBay's window already is) | Truly inside the window. No extension, no Chrome helper, no Web Store wait. Has its own logins instead of Chrome's profiles. | **Yes** |
| A live picture of a hidden Chrome window, with input passed through | Keeps Chrome's profiles, but it's still a trick underneath, with lag | No |
| Forcing Chrome's window inside shellBay's (`SetParent`) | Chrome doesn't support it. Menus, focus and typing break | No |
| Matt's Chrome window kept over the panel (the first build) | Matt hated how it felt | No, removed |

## How it works

**The browser.** Each browser tab is a WebView2 view inside shellBay's window, placed over the Browser tab's page area. Only the tab showing is visible. It moves, resizes and hides with the panel, because it's part of the window. *(Tauri's `Window::add_child`, behind its `unstable` feature.)*

**Its own logins.** The browser keeps its data in its own folder in shellBay's home, separate from shellBay's own screens. Logins, cookies and site settings stay between runs and survive updates. There's one browser profile. *(My call: several profiles can come later if Matt wants them.)*

**shellBay's own toolbar.** Above the page, shellBay draws:
- a row of tabs, each with its page's title and icon and a close button, plus **New tab**
- back, forward and reload buttons, and an address bar, which takes a web address or words to search
- **Pop out**, which moves the browser into a window of its own, and **Back in the panel**

Links that open a new window open as a new tab instead. Downloads go to Matt's Downloads folder, and a line under the toolbar names the file with **Show in folder**.

**Which window.** One set of tabs is shared by all of shellBay. They show in whichever shellBay window has the Browser tab showing, and move between windows when he switches. *(My call. Tauri's `Webview::reparent`.)*

**Agents.** The tools are the same: `browser_open`, `browser_read`, `browser_click`, `browser_type`, `browser_screenshot` and `browser_tabs`. shellBay's window process carries them out through WebView2's own DevTools connection (`CallDevToolsProtocolMethod`). No port is opened, so nothing else on the computer can reach it. The page-reading code from the extension moves over: numbered elements, password fields never read, the page's words marked as the page's and not the person's, and "the page changed after you allowed this". `browser_tabs` lists the built-in browser's tabs only.

**Local files.** An agent may open files in its chat's folder (`file:///` under it), which is how it shows Matt a page it built. Other local files are refused: "That file is outside this chat's folder." Matt can open any file himself from the address bar. *(My call: the old build had Chrome's file switch off by default, and this keeps agents to the folder they already work in.)*

**After a restart.** Tabs don't come back when shellBay restarts. Logins do. *(My call: keeping tabs and which chat owned them would need storage the keeper re-ties. It can come later.)*

**Approvals.** Unchanged. Clicking and typing follow the chat's permission setting, with the **Allow** / **Don't allow** card. Typing into a password field always asks.

**Seeing the agent at work.** There's no yellow Chrome bar now. While an agent drives a tab, that tab shows a small dot, and a line under the toolbar says which chat is using it, with **Stop the agent here**. That works like the old Cancel: the agent can't use that tab again until its chat's next turn, and the tool says "The person stopped you using this tab."

**Background chats.** Unchanged. A chat Matt isn't looking at works in its own tab without taking the view away. Its row says "Using the browser", and its tab comes to the front when he opens that chat. Hidden tabs keep running and can be read and screenshotted.

**shellBay's window closed.** The browser lives in the window process. If no shellBay window is open, the tools say "shellBay's window is closed, so the browser isn't there. Ask the person to open shellBay."

**shellBay's menus and dialogs.** The browser sits above the page's own drawing, so a shellBay menu or dialog that opens over the panel would be hidden under it. While one is open, the browser shows a still picture of itself in its place. The menu-and-dialog tracking from the first build stays.

**The setting.** On by default, since there's no Web Store wait now. Settings keeps **Turn off** for anyone who doesn't want it. *(My call. Matt asked for off-by-default only because of the Web Store.)*

**What goes.** The extension, the Chrome helper (the native host), the registry entries, the Chrome window glue, the Chrome profile list, `--browser-off` and its uninstall step, and the Web Store listing draft. They stay in git history. The extension key file on Matt's disk is left alone. The first build was never released and its registry entries are already gone from Matt's machine, so no clean-up step ships. Matt can remove the hand-loaded copy from chrome://extensions himself.

## Not in this

- Chrome's profiles, logins or extensions.
- Several browser profiles.
- Browser extensions inside the built-in browser.
- Passkeys. In the sign-in check (2026-12-25) Google's page loaded with no "browser not secure" block and Matt signed in to YouTube Studio with his password, but the Windows passkey prompt failed ("There was a problem signing in with your passkey"). Sign in with a password and the usual second step.
- Known untried: linkedin.com, facebook.com, reddit.com and a bot-checked research site (researchgate.net was the pick) weren't signed in to during the check. If one refuses, Pop out or a user-agent change is the next thing to try.

**Signing in.** Some sites, Google most of all, refuse sign-in inside built-in browsers or sign in through a pop-up window. The first task of the build is a quick check, with Matt signing in himself, that these work in shellBay's browser: studio.youtube.com (a Google sign-in), linkedin.com, facebook.com and reddit.com. Matt also wants it for research on sites that turn away automated fetches (bot checks such as Cloudflare's), so the check includes one of those too. Pop-ups that a page opens for signing in stay real pop-up windows, not tabs, and close themselves as usual. Any site that still refuses is written down as a known limit.

## Left to the builder

- How the page-reading code is shared between Rust and the page (one script injected through DevTools is the obvious way).
- The look of the toolbar and tabs, in shellBay's palette and following its button-wording rules.
- The search engine for words typed in the address bar. *(Suggestion: a setting, defaulting to Google.)*
- Tests: window tests drive the real built-in browser against pages from a local test server. Nothing touches Matt's Chrome or his registry.
