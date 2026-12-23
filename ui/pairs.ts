// Chats that talk: the messages they sent each other through shellBay, which the keeper keeps on the chat that got them.
import type { Session } from '../shared/types.ts'

/** How long two chats show as talking after a message, and as talking right now. */
export const TALK_MS = 10 * 60_000, NOW_MS = 60_000

export type Pair = {
  a: string; b: string; said: string; /** A message went over a moment ago. */ now: boolean
  /** For a group: every chat in it, by chat id. */ members?: string[]; /** Messages in the group wait for Matt. */ held?: boolean
}

/** The pairs among these chats, by their chat ids, the latest message for each. */
export function heardPairs(sessions: Pick<Session, 'id' | 'chatId' | 'heard'>[], now = Date.now()): Pair[] {
  const chat = new Map(sessions.map((s) => [s.id, s.chatId])), found = new Map<string, Pair & { at: number }>()
  for (const s of sessions) for (const h of s.heard ?? []) {
    const from = chat.get(h.from), age = now - h.at
    if (!from || !s.chatId || age >= TALK_MS) continue
    const [a, b] = [from, s.chatId].sort(), key = `${a} ${b}`
    if ((found.get(key)?.at ?? 0) < h.at) found.set(key, { a, b, said: h.said, now: age < NOW_MS, at: h.at })
  }
  return [...found.values()].sort((x, y) => (x.a + x.b < y.a + y.b ? -1 : 1)).map(({ at: _, ...p }) => p)
}

/** The groups among these chats: chats that message each other, all of them as one. */
export function groupPairs(sessions: Pick<Session, 'chatId' | 'heard' | 'group' | 'held' | 'open' | 'status'>[], now = Date.now()): Pair[] {
  const by = new Map<string, typeof sessions>()
  for (const s of sessions) if (s.group && s.chatId && (s.open || s.status === 'asleep')) by.set(s.group, [...(by.get(s.group) ?? []), s])
  return [...by.values()].filter((m) => m.length > 1).map((m) => {
    const members = m.map((s) => s.chatId!).sort(), last = m.flatMap((s) => s.heard ?? []).sort((x, y) => y.at - x.at)[0]
    return { a: members[0], b: members.at(-1)!, members, said: last?.said ?? '', now: !!last && now - last.at < NOW_MS, held: m.some((s) => !!s.held?.length) }
  })
}

/** Names as a person lists them: "A", "A and B", "A, B and C". */
export const and = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
