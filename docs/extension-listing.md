# Chrome Web Store listing: shellBay browser

Text for the listing form, written for Matt to paste in. The extension is the `extension/` folder. Pack it as a zip of that folder's contents. Its ID comes from the `key` in manifest.json, so it must be uploaded with that key in place.

## Name

shellBay browser

## Summary (132 characters at most)

Lets the Claude and Codex chats you run in shellBay open pages, read them and click in your own Chrome while you watch.

## Description

I built shellBay to run Claude Code and Codex side by side on Windows. A lot of what I ask them to do ends up on a website, and I didn't want a separate browser with none of my logins. So this extension lets them use my own Chrome, in my own profile, right in shellBay's side panel.

It only does something when the shellBay app on your PC asks it to. An agent can open a page, read its text, take a screenshot, see your tabs, click and type. Clicking and typing follow the permission setting of the chat that asks, so by default shellBay asks you first. You'll see Chrome's yellow "started debugging this browser" bar while an agent is working in a tab. Click Cancel on that bar and it stops.

It won't read what's in password or card fields. It won't open Chrome's own pages, other extensions or the Web Store.

You need shellBay installed for this to do anything. It's free and open source: https://github.com/mattgauzza/shellBay

## Category

Developer Tools

## Single purpose

Lets the shellBay desktop app on the same PC open, read and use web pages in this Chrome profile for the AI agents the person runs in shellBay.

## Permission justifications

| Permission | Why it's needed |
|---|---|
| debugger | To read a page, take a screenshot, click and type in the tab an agent is working in. Chrome shows its debugging bar while this is on, and the person can cancel it. |
| tabs | To open a tab for an agent, list the person's tabs when an agent asks, and bring the right tab to the front. |
| nativeMessaging | To talk to the shellBay app on the same PC. It's the only thing the extension takes commands from. |

## Host permissions

None. Pages are reached through the debugger permission, one tab at a time, when shellBay asks.

## Remote code

No. All the code is in the package.

## Data use

- The extension doesn't send anything to a server. It only talks to the shellBay app on the same PC.
- Page text and screenshots go to shellBay, which passes them to the agent the person is running (Claude Code or Codex, with their own account).
- It never reads password, card number, card code or one-time code fields.
- Nothing is sold or used for ads.

Privacy policy URL: [privacy policy URL]
