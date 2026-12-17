import type { Session } from '../shared/types.ts'

const quoted = (f: string) => (/\s/.test(f) ? `"${f}"` : f)
/** How a file is named in a message. Codex takes plain paths. */
export const named = (agent: Session['agent'], f: string) => (agent === 'codex' ? quoted(f) : `@${quoted(f)}`)

/** The part of a message that asks for suggestions, right before the cursor. */
export function asking(agent: Session['agent'], draft: string, at: number): { what: '/' | '@' | '$'; text: string; from: number } | null {
  const before = draft.slice(0, at), command = /^\/([\w:.-]*)$/.exec(before)
  if (command) return { what: '/', text: command[1], from: 0 }
  const word = /(?:^|\s)([@$])([^\s@$"]*)$/.exec(before)
  return word && (word[1] === '@' || agent === 'codex') ? { what: word[1] as '@' | '$', text: word[2], from: at - word[2].length - 1 } : null
}
/** The best first: those that begin with it, then those that have it in their name, then in what they say. */
export function fitting<T extends { name: string; about: string }>(all: T[], typed: string): T[] {
  const t = typed.toLowerCase()
  const rank = (o: T) => { const n = o.name.toLowerCase(); return n === t ? 0 : n.startsWith(t) ? 1 : n.split(/[:-]/).some((w) => w.startsWith(t)) ? 2 : n.includes(t) ? 3 : t.length > 2 && o.about.toLowerCase().includes(t) ? 4 : 9 }
  return all.map((o) => [rank(o), o] as const).filter((x) => x[0] < 9).sort((a, b) => a[0] - b[0]).map((x) => x[1])
}
