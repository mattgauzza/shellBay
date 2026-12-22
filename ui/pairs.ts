// Chats that talk: the messages they sent each other through shellBay, which the keeper keeps on the chat that got them.
import type { Session } from '../shared/types.ts'

/** How long two chats show as talking after a message, and as talking right now. */
export const TALK_MS = 10 * 60_000, NOW_MS = 60_000

export type Pair = { a: string; b: string; said: string; /** A message went over a moment ago. */ now: boolean }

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
