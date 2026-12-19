import type { Change } from '../shared/bridge.ts'

/** A line of a change: kept, taken out, put in, or a gap between parts. */
export type Row = { k: ' ' | '-' | '+' | '~'; t: string }
const MOST = 4_000_000

/** The lines two texts share, and what each has of its own, in order. */
export function diffLines(a: string, b: string): Row[] {
  const x = a.split('\n'), y = b.split('\n')
  // what both start and end with needs no comparing
  let s = 0, e = 0
  while (s < x.length && s < y.length && x[s] === y[s]) s++
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++
  const xs = x.slice(s, x.length - e), ys = y.slice(s, y.length - e)
  const head: Row[] = x.slice(0, s).map((t) => ({ k: ' ', t })), tail: Row[] = x.slice(x.length - e).map((t) => ({ k: ' ', t }))
  if (xs.length * ys.length > MOST) return [...head, ...xs.map((t): Row => ({ k: '-', t })), ...ys.map((t): Row => ({ k: '+', t })), ...tail]
  const n = xs.length, m = ys.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = xs[i] === ys[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const mid: Row[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (xs[i] === ys[j]) { mid.push({ k: ' ', t: xs[i] }); i++; j++ }
    else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ k: '-', t: xs[i++] })
    else mid.push({ k: '+', t: ys[j++] })
  }
  while (i < n) mid.push({ k: '-', t: xs[i++] })
  while (j < m) mid.push({ k: '+', t: ys[j++] })
  return [...head, ...mid, ...tail]
}

/** Only a few kept lines around what changed. */
function near(rows: Row[], keep = 3): Row[] {
  const out: Row[] = [], changed = rows.map((r) => r.k !== ' ')
  let gap = false
  rows.forEach((r, i) => {
    const close = changed.slice(Math.max(0, i - keep), i + keep + 1).some(Boolean)
    if (r.k !== ' ' || close) { out.push(r); gap = false } else if (!gap) { out.push({ k: '~', t: '' }); gap = true }
  })
  return out
}

/** The lines of a change as a diff. */
export function rowsOf(c: Change): Row[] {
  if (c.edits) return c.edits.flatMap((e, i) => [...(i ? [{ k: '~', t: '' } as Row] : []), ...near(diffLines(e.old, e.new))])
  if (c.whole !== undefined) return c.whole.replace(/\n$/, '').split('\n').map((t) => ({ k: '+', t }))
  return (c.patch ?? '').replace(/\n$/, '').split('\n').map((l): Row => l.startsWith('@@') ? { k: '~', t: l.slice(2).trim() } : l[0] === '+' || l[0] === '-' ? { k: l[0], t: l.slice(1) } : { k: ' ', t: l.slice(1) })
}
export const counted = (rows: Row[]) => ({ added: rows.filter((r) => r.k === '+').length, removed: rows.filter((r) => r.k === '-').length })
/** What the change did, said plainly. */
export function changeVerb(c: Change) { return c.created || c.kind === 'add' ? 'Created' : c.kind === 'delete' ? 'Deleted' : c.whole !== undefined ? 'Wrote' : 'Edited' }

