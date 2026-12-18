// The agents a chat started, each under the one that started it.
import type { Helper } from '../shared/bridge.ts'

export type Row = Helper & { depth: number }
/** Working ones first, then the one that did something last. */
const first = (a: Helper, b: Helper) => Number(b.state === 'working') - Number(a.state === 'working') || b.at - a.at

/** Each agent under the one that started it. One whose starter is not known is listed at the top. */
export function nested(all: Helper[]): Row[] {
  const ids = new Set(all.map((h) => h.id)), under = Map.groupBy([...all].sort(first), (h) => (h.parent && ids.has(h.parent) ? h.parent : '')), out: Row[] = [], seen = new Set<string>()
  const add = (parent: string, depth: number) => { for (const h of under.get(parent) ?? []) if (!seen.has(h.id)) { seen.add(h.id); out.push({ ...h, depth }); add(h.id, depth + 1) } }
  add('', 0)
  return out
}
