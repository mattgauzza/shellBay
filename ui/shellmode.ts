// Commands typed after "!" in a chat, as in Claude Code's shell mode. shellBay runs them in the chat's folder,
// shows what they printed, and the agent gets them with the next message, so a command alone costs no reply.
import { useSyncExternalStore } from 'react'

export type Run = { key: string; command: string; /** Null while it runs. */ out: string | null; code: number | null }

/** What the agent is told of what one printed, at most, in characters: the end, where the answer usually is. */
const MOST = 20_000
const runs = new Map<string, Run[]>(), heard = new Set<() => void>()
let version = 0
const changed = () => { version++; heard.forEach((f) => f()) }

/** The commands run in one chat that the agent has not been told of yet. */
export function useRuns(id: string): Run[] {
  useSyncExternalStore((f) => { heard.add(f); return () => void heard.delete(f) }, () => version)
  return runs.get(id) ?? []
}

export function runHere(id: string, cwd: string, command: string) {
  const r: Run = { key: crypto.randomUUID(), command, out: null, code: null }
  runs.set(id, [...(runs.get(id) ?? []), r]); changed()
  void bay.shellRun(r.key, cwd, command).then((a: { out: string; code: number | null }) => { r.out = a.out; r.code = a.code }, (e: Error) => { r.out = e?.message || 'It did not run' }).finally(changed)
}
export const stopRun = (r: Run) => void bay.shellStop(r.key)

const ending = (t: string) => (t.length > MOST ? `…\n${t.slice(-MOST)}` : t)
/** A message with the commands that ended since the last one ahead of it, as Claude Code writes them. They are then the agent's. */
export function withRuns(id: string, text: string): string {
  const all = runs.get(id) ?? [], done = all.filter((r) => r.out !== null)
  if (!done.length) return text
  runs.set(id, all.filter((r) => r.out === null)); changed()
  return `${done.map((r) => `<bash-input>${r.command}</bash-input>\n<bash-stdout>${ending(r.out!)}</bash-stdout>`).join('\n')}\n\n${text}`
}

const RAN = /<bash-input>([\s\S]*?)<\/bash-input>\s*(?:<bash-stdout>([\s\S]*?)<\/bash-stdout>)?\s*(?:<bash-stderr>([\s\S]*?)<\/bash-stderr>)?/g
export type Part = { text: string } | { command: string; out: string }
/** A message as its words and the commands that came with it, in order. */
export function shellParts(text: string): Part[] {
  const parts: Part[] = []
  let at = 0
  for (const m of text.matchAll(RAN)) {
    const before = text.slice(at, m.index).trim()
    if (before) parts.push({ text: before })
    parts.push({ command: m[1].trim(), out: [m[2], m[3]].filter((x) => x?.trim()).join('\n').trim() })
    at = m.index + m[0].length
  }
  const after = text.slice(at).trim()
  if (after || !parts.length) parts.push({ text: parts.length ? after : text })
  return parts
}
/** A message's words, without the commands that came with it. */
export const shellWords = (text: string) => shellParts(text).flatMap((x) => ('text' in x ? [x.text] : [])).join('\n\n')
