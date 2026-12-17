import type { Said } from '../shared/bridge.ts'

/** When what an agent does now began: the last thing it was told, or the last change that was seen. Null when neither is known, because a wrong time is worse than none. */
export function workingSince(said: Said[], movedAt?: number, seen?: number): number | null {
  return Math.max(said.findLast((x) => x.who === 'you' || x.who === 'other')?.at ?? 0, movedAt || seen || 0) || null
}
