export type Agent = 'claude' | 'codex' | 'copilot' | 'shell' | 'command'
export type Status = 'needs-you' | 'working' | 'running' | 'quiet' | 'done' | 'idle' | 'ended' | 'asleep'

export type Session = {
  id: string
  agent: Agent
  /** As the user typed it, for example "claude --model haiku". Empty for a plain shell. */
  command: string
  cwd: string
  project: string
  projectRoot: string
  title: string
  titleBy: 'user' | 'agent' | 'default'
  status: Status
  /** The question or error behind the status, when known. */
  note: string
  /** The note says why it stopped with an error. */
  failed?: boolean
  /** The file and what would change in it, while it asks to edit one. */
  asking?: { file: string; change: import('./bridge.ts').Change } | null
  /** The plan's limits, as Claude's status line last gave them. */
  limits?: Record<string, { used_percentage?: number; resets_at?: number | null } | null> | null
  /** How many tokens its model can hold, when its agent said. */
  fits?: number | null
  chatId: string | null
  /** Another Claude account than the default one. */
  account?: string | null
  /** Where it runs, when that is not this PC. */
  remote?: { host: string; folder: string; chat: string | null; tunnel: string | null; /** The connection dropped. */ lost: boolean } | null
  createdAt: number
  /** When it last got a request, began or stopped working, or ended. */
  movedAt?: number
  endedAt: number | null
  exitCode: number | null
  order: number
  /** In the main list. Closed sessions are kept, but listed apart. */
  open: boolean
  closedAt: number | null
  /** It was running when the keeper stopped. */
  interrupted: boolean
  /** It was working when that happened. */
  midway?: boolean
  /** The agent's chat has at least one message, so it can be continued. */
  started: boolean
  /** A localhost address the session printed. */
  url: string | null
  /** The latest thing the person asked the agent for. */
  asked?: string
  /** When it last printed anything, for a session that has gone quiet. */
  quietSince?: number | null
  /** When it goes on by itself, while a usage limit holds it up. */
  resumesAt?: number | null
  /** True when permission prompts cannot be detected. */
  weak: boolean
  /** Its agent runs as an engine that shellBay talks to in data, not in a terminal. */
  engine?: boolean
  /** It can run as an engine here, so its terminal can go back to being a chat. */
  engineOk?: boolean
  /** While it is asleep: the programs it left running that served a port, which start again when it wakes. */
  slept?: { command: string; folder: string; ports: number[] }[]
  /** The last message each other chat sent it through shellBay, newest last. */
  heard?: { from: string; at: number; said: string }[]
  /** The group of chats it talks with, the same for each of them. Empty when it is in none. */
  group?: string
  /** Messages from its group that wait for Matt. */
  held?: string[]
  /** For a terminal an agent opened: the session of the chat that opened it. */
  openedBy?: string
  /** How many turns its engine has finished. */
  turns?: number
  /** Its agent is using the browser in the side panel this turn. */
  browsing?: boolean
  /** A click or typing in the browser that waits for Matt to allow it. */
  browserAsk?: { id: string; text: string } | null
  /** Its agent asked for the browser while the side panel had none. */
  browserWant?: boolean
}

export type Size = { cols: number; rows: number }

/** What one session's agent needs in order to report to shellBay. */
export type HookFiles = { claudeSettings?: string; copilotPlugin?: string; env?: Record<string, string> }

/** What an agent that runs as an engine says, as the keeper sends it. */
export type EngineChoice = { id: string; name: string; efforts: string[]; /** The model it stands for, as the agent reports it while it works. */ resolved: string; about: string }
export type EngineEvent =
  | { k: 'text'; d: string }
  | { k: 'step'; n: string; tool: string; about: string }
  | { k: 'stepEnd'; n: string; out: string; failed: boolean }
  | { k: 'file'; path: string; diff: string }
  | { k: 'ask'; ask: string; tool: string; about: string; input: unknown; always: boolean }
  | { k: 'asked'; ask: string }
  | { k: 'turn' }
  | { k: 'turnEnd'; failed: string | null }
  | { k: 'choices'; models: EngineChoice[]; modes: string[]; /** The commands and skills it takes after "/" as an engine. */ commands: { name: string; about: string; hint: string }[] }
  | { k: 'now'; model: string; effort: string; mode: string }
  | { k: 'limits'; v: unknown }
  | { k: 'fits'; n: number }
  | { k: 'refused'; why: string }
  | { k: 'plan'; items: unknown }
  | { k: 'exit'; code: number }
export type Allow = 'once' | 'always' | 'deny'
