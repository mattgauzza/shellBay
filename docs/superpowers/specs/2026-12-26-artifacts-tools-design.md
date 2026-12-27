# Artifacts for every agent in shellBay

## Why
Claude Code turns its artifact tools off in the scripted mode shellBay runs chats in (`claude -p`, stream-json), and no setting turns
them on. Codex has no artifacts at all. Matt wants agents in shellBay to make artifacts anyway: shown locally for every agent,
and published to claude.ai when asked. shellBay doesn't pretend to be another client to get them (decided 2026-12-26).

## What
Two tools in shellBay's own tool server, given to Claude and Codex chats alike:

- `show_artifact(path)`: shows an HTML file from the chat's folder (made in its `artifacts` folder) as a page tab in the side
  panel, through the built-in browser. Local only: no login, no tokens. Refused for files outside the chat's folder, and when the
  browser setting is off (the answer gives the file's path instead).
- `publish_artifact(path, title, address?)`: publishes that file to claude.ai and answers with its link, or a new version of the
  artifact at `address`. shellBay starts real interactive Claude Code, hidden, in a terminal of its own (a place artifacts are
  supported), allowed only the artifact tools and writing a file, with hooks off. It asks it to do the request written in a file,
  waits for the link (up to 150 seconds), and closes it. It needs a Claude login on the PC, also for Codex chats. The environment
  is fresh (`fresh_env`), so a parent's `CLAUDE_CODE_ENTRYPOINT=sdk-cli` can't turn artifacts off there.

The tool descriptions tell agents how to use them: visual things as one HTML file in `artifacts/`, shown with `show_artifact`,
published only when the person asks.

## Approaches considered
- Claim to be the VS Code extension (`CLAUDE_CODE_ENTRYPOINT=claude-vscode`): works, but misreports shellBay to Anthropic. Rejected.
- Move the chat to its terminal to publish: honest but clumsy, and nothing for Codex. Rejected for the tool above.

## Tests
- Paths: inside the chat's folder only.
- Publish: against a pretend publisher (`SHELLBAY_PUBLISHER`), never Matt's account. It reads the request from
  `SHELLBAY_PUBLISH_REQUEST` and writes the link where it says.
- Codex gets a tool time limit long enough for a publish.

## Not in this
Comments, artifact databases, deleting artifacts. Pages with several files (one HTML file only).
