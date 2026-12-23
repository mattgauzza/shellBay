# Ideas, terminal tabs and the side panel's tabs

## Why

Matt often thinks of the next thing to tell an agent while it works. Typing it in the box risks sending it too early and derailing the agent. Leaving it there blocks typing something else. Keeping it in his head means forgetting it. He wants a place to build messages for later, with everything the box can do, and to line them up so they go out by themselves.

Agents can now open terminals (open_terminal). Matt wants to see them next to the chat that opened them.

The side panel's tabs crowd into each other when the panel is narrow ("AgentsUsageTools").

## What Matt decided

- A Markdown editor in the right side panel, in a tab, split into segments. Each segment is one message.
- Each segment works like the chat box: pasted pictures, quotes, file tags, references. Not just text.
- A segment can be sent now or queued.
- A sent segment leaves the list.
- The tab is called Ideas. (Matt suggested Idea or Todo; Todo is taken by the agent's todo list in the chat.)
- Ideas belong to one chat.
- A terminal a chat opened shows in its side panel when there is one.
- The side panel's tabs behave like the tabs at the top of shellBay.

## How it works

**Ideas tab.** A tab, "Ideas", with the number of ideas when there are any ("Ideas 2"). It holds a list of segments, then "New idea". Each segment is a small editor:
- Typing, pasting a picture, dropping a file, `@` for a file, and a quote from the chat work as in the chat box, with the same tags and the attached files listed under the segment.
- Markdown shows lightly styled (headings, bold, lists, code), but stays text: that is what the agent gets.
- Buttons: **Send** (now, as Enter in the box does), **Queue** / **Unqueue**, and **Delete**. Segments can be dragged to change their order.
- Queued segments are marked Next, 2nd, 3rd. When the agent ends its turn, the first queued one goes out, one per turn. If the agent is asking Matt something, the queue waits until he has answered. If the chat is asleep, the next queued one wakes it, as a message does.
- A segment that is sent leaves the list and shows in the chat as anything sent does.
- Ideas are saved with the chat, so a restart or power cut keeps them.
- The Quote button in the chat puts the quote where Matt typed last: the box or an idea.

**Terminal tabs.** When the chat has opened a terminal (open_terminal), a tab named after it appears ("Preview"). With more than one, one tab "Terminals 2" with a list to pick from. The tab shows the terminal's output, live and read-only, with **Open**, which shows it full size where it can be typed in, and **Close**. (A terminal has one size for every window, so a live terminal in the narrow panel would squash the full-size one too.) With no terminal, there is no tab.

**The tab bar.** The side panel's tabs keep their width and the bar scrolls sideways, with arrows at its ends when they do not all fit, as the tabs at the top do. The chosen tab is scrolled into view. Tabs that show only when they have something (Running, terminals) stay that way.

## Not in this

- Ideas shared by a project, or moving an idea to another chat.
- Typing into a terminal in the side panel.
- Sending an idea to several chats at once.

## Left to the builder

- How the editor styles Markdown, as long as what is sent is the text as typed.
- Where on disk ideas are kept, as long as they survive a restart and go with the chat.
