import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { and, groupPairs, heardPairs, type Pair } from './pairs.ts'
import type { Helper, Program, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { nested, took } from './Agents.tsx'
import { portText } from './Programs.tsx'

const SHOWN = 5, EVERY_MS = 3000, TALK_MS = 10 * 60_000, NOW_MS = 60_000, LANES = 3
export const idOf = (x: Program) => x.began + x.pid

/** Under a session in the list: the agents that work for it, and the commands and programs it runs. */
export function Under({ title, helpers, programs, shut, onFold, now, onOpen, onAll, program, onProgram }: {
  title: string; helpers: Helper[]; programs: Program[]; shut: boolean; onFold(): void
  now: string | null; onOpen(h: Helper): void; onAll(): void; program: string | null; onProgram(x: Program): void
}) {
  const rows = nested(helpers.filter((h) => h.state === 'working')), done = helpers.length - rows.length
  if (!rows.length && !programs.length) return null
  const count = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? '' : 's'}`] : [])
  return (
    <div className="helpers" role="group" aria-label={`Started by ${title}`}>
      <button className="branch" aria-expanded={!shut} onClick={onFold}><svg viewBox="0 0 16 16" aria-hidden><path d="m6 4.5 4 3.5-4 3.5" /></svg>{[...count(rows.length, 'agent'), ...count(programs.length, 'program')].join(', ')}</button>
      {!shut && <div className="kids">
        {rows.slice(0, SHOWN).map((h) => (
          <button key={h.id} className="helper" aria-current={now === h.id ? true : undefined} style={{ paddingLeft: 12 + h.depth * 14 }} title={[h.title, h.doing].filter(Boolean).join('\n\n')} onClick={() => onOpen(h)}>
            <i className="dot working" /><span>{h.title || h.kind}</span><em>{took(h)}</em>
          </button>
        ))}
        {rows.length > SHOWN && <button className="helper more" onClick={onAll}><span>and {rows.length - SHOWN} more</span></button>}
        {rows.length > 0 && done > 0 && <button className="helper more" onClick={onAll}><span>{done} finished</span></button>}
        {programs.map((x) => (
          <button key={idOf(x)} className="helper runs" aria-current={program === idOf(x) ? true : undefined} title={`See what it prints. It runs in the background in ${x.folder}\n\n${x.runs}`} onClick={() => onProgram(x)}>
            <i className="dot running" /><span>{x.runs}</span><em>{portText(x)}</em>
          </button>
        ))}
      </div>}
    </div>
  )
}

/** Two chats that talk. */
export type { Pair }

/** Who talks to whom among the chats that are open, looked at every few seconds. */
export function usePairs(sessions: Session[], outside: RecentChat[]) {
  const [pairs, setPairs] = useState<Pair[]>([])
  const key = [...new Set([...sessions.filter((s) => s.open && s.agent === 'claude' && !s.remote && s.endedAt === null).map((s) => s.chatId), ...outside.filter((c) => c.agent === 'claude').map((c) => c.chatId)])].filter(Boolean).sort().join()
  useEffect(() => {
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const all = key.includes(',') ? await bay.talks(key.split(',')).catch(() => []) : [], found = new Map<string, Pair>()
        if (off) return
        // the latest comes first
        for (const t of all) {
          const [a, b] = [t.from, t.to].sort(), age = Date.now() - t.at
          if (age < TALK_MS && !found.has(a + b)) found.set(a + b, { a, b, said: t.said, now: age < NOW_MS })
        }
        const next = [...found.values()].sort((x, y) => (x.a + x.b < y.a + y.b ? -1 : 1))
        setPairs((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next))
      }
      timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [key])
  // and those that sent each other messages through shellBay, Codex too
  // a group is drawn and named as one, so two chats in it are not a pair as well
  return useMemo(() => {
    const groups = groupPairs(sessions), grouped = (p: Pair) => groups.some((g) => g.members!.includes(p.a) && g.members!.includes(p.b))
    const seen = new Set(pairs.map((p) => p.a + p.b))
    return [...groups, ...[...pairs, ...heardPairs(sessions).filter((p) => !seen.has(p.a + p.b))].filter((p) => !grouped(p))]
  }, [pairs, sessions])
}

/** Says in a row of the list who it talks with. */
export function Talking({ chat, pairs, nameOf }: { chat: string | null; pairs: Pair[]; nameOf(chat: string): string | undefined }) {
  const group = pairs.find((p) => chat && p.members?.includes(chat))
  if (group) {
    const names = group.members!.filter((m) => m !== chat).flatMap((m) => nameOf(m) ?? [])
    return <span className="talk" title={group.said && `The last message:\n${group.said}`}>In a group with {and(names)}{group.held && ', waiting for you'}</span>
  }
  const mine = pairs.filter((p) => chat && (p.a === chat || p.b === chat)), names = mine.flatMap((p) => nameOf(p.a === chat ? p.b : p.a) ?? [])
  if (!names.length) return null
  return <span className="talk" title={`The last message:\n${mine[0].said}`}>Talking with {names[0]}{names.length > 1 && ` and ${names.length - 1} more`}</span>
}

/** Lines in the margin of the list, from one row to the other. */
export function Links({ pairs, list }: { pairs: Pair[]; list: RefObject<HTMLElement | null> }) {
  const [lines, setLines] = useState<{ key: string; d: string; now: boolean }[]>([]), [, again] = useState(0)
  // the list is not there yet when it first appears with these lines in it, so they are drawn once it is
  useEffect(() => { const n = list.current; if (!n) return; const o = new ResizeObserver(() => again((k) => k + 1)); o.observe(n); again((k) => k + 1); return () => o.disconnect() }, [])
  // the rows move with everything that changes in the list
  useLayoutEffect(() => {
    const n = list.current
    if (!n) return
    const box = n.getBoundingClientRect(), rows = [...n.querySelectorAll<HTMLElement>('[data-chat]')]
    const dot = (chat: string) => { const r = rows.find((x) => x.dataset.chat === chat)?.querySelector('.dot')?.getBoundingClientRect(); return r && { x: r.left - box.left - 3, y: r.top - box.top + n.scrollTop + r.height / 2 } }
    const next = pairs.flatMap((p) => {
      const ends = (p.members ?? [p.a, p.b]).map(dot).filter((e) => !!e).sort((a, b) => a.y - b.y)
      return ends.length >= 2 ? [{ p, top: ends[0], low: ends.at(-1)!, middle: ends.slice(1, -1) }] : []
    }).slice(0, LANES).map(({ p, top, low, middle }, i) => {
      const x = 4 + i * 4, r = 6
      // one line down the margin, with a branch to each chat in a group between the two ends
      return { key: p.a + p.b, now: p.now, d: `M${top.x} ${top.y}H${x + r}Q${x} ${top.y} ${x} ${top.y + r}V${low.y - r}Q${x} ${low.y} ${x + r} ${low.y}H${low.x}` + middle.map((m) => `M${x} ${m.y}H${m.x}`).join('') }
    })
    if (JSON.stringify(next) !== JSON.stringify(lines)) setLines(next)
  })
  return <svg className="links" aria-hidden>{lines.map((l) => <path key={l.key} className={l.now ? 'now' : ''} d={l.d} />)}</svg>
}
