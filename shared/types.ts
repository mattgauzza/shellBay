export type Agent = 'claude' | 'codex' | 'copilot' | 'shell' | 'command'
export type Status = 'needs-you' | 'working' | 'running' | 'quiet' | 'done' | 'idle' | 'ended'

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
}

export type Size = { cols: number; rows: number }

/** What one session's agent needs in order to report to shellBay. */
export type HookFiles = { claudeSettings?: string; copilotPlugin?: string; env?: Record<string, string> }
