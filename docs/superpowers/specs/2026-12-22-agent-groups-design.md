# Agent groups

## Why

Agents that work on the same thing need to talk as a group. Today a chat can send a message to one other chat. Three chats working together, such as two Claudes and a Codex on gauzzaDocs, end up in pairs: what one says reaches one of the others, and the third misses it.

## What Matt decided

- A group forms by itself. Nobody sets it up.
- Matt can tell an agent to leave its group, or tell an agent to remove another one.
- Approach 1: the group grows from messages, and an agent can send to the whole group or to one member.
- The `[Message from "…"]` names and previews get fixed. (Done separately, before this.)

## How it works

**Forming.** When a chat sends a message to another chat, the two are in a group. If either one is already in a group, the other joins that group. If both are in different groups, the two groups become one. A chat is in one group at most.

**Talking.** `send_message` keeps `to` for one member by name. A new value, `to: "group"`, sends to every other member. Each member gets the letter shellBay already writes, saying that it came to the group, and who else is in it, so the agent knows that its answer can go to the group too.

**Leaving and removing.** Two new tools for agents:
- `leave_group`: the chat leaves its group.
- `remove_from_group` with a member's name: that member leaves the group, and gets a note saying who removed it.

An agent uses them when Matt tells it to. A group with one member left ends.

**The list.** Members of a group are shown joined, all of them, not in pairs. The line under a chat says "In a group with A and B" in place of "Talking with A".

**Kept.** Groups are saved with the sessions, so they come back after a restart, and a member that is asleep gets its messages when it wakes, as it does now.

## The safeguard (my proposal, Matt has not decided)

When the agents in a group send more than a set number of messages to each other with no message from Matt, shellBay holds the next ones and the list says the group is waiting for him. One message from Matt to any member lets them go on. The number is a setting, 10 by default, and 0 turns it off. Without it, a group can keep itself going all night and use up the plan.

## Not in this

- A room page of its own where Matt reads and writes to everyone at once. Matt talks to the group through any member's chat.
- Chats in a terminal. They cannot take messages from shellBay, so they cannot be in a group.
- Groups across PCs.

## Left to the builder

- What the letter for a group message says, within the style of the one shellBay writes now.
- How the joined members are drawn in the list, within the look of the lines drawn now.
