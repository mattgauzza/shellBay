import type { Said } from '../shared/bridge.ts'

/** When what an agent does now began: the last thing it was told, or the last change that was seen. Null when neither is known, because a wrong time is worse than none. */
export function workingSince(said: Said[], movedAt?: number, seen?: number): number | null {
  return Math.max(said.findLast((x) => x.who === 'you' || x.who === 'other')?.at ?? 0, movedAt || seen || 0) || null
}

/** The last message an agent was told, from the end of its chat. Only the end is read, so one that long work pushed out of it is kept. */
export function lastTold(was: Said | null, said: Said[]): Said | null {
  const t = said.findLast((x) => x.who === 'you' || x.who === 'other')
  return t && (!was || t.at > was.at) ? t : was
}
