import { useEffect, useState } from 'react'
import type { Helper } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Skeleton } from './Skeleton.tsx'
import { isAgent } from './store.ts'

const EVERY_MS = 3000, SHOWN = 5
const STATE = { working: 'Working', done: 'Done', stopped: 'Stopped' }, DOT = { working: 'working', done: 'idle', stopped: 'ended' }
export type Row = Helper & { depth: number }

/** Each agent under the one that started it. One whose starter is not known is listed at the top. */
export function nested(all: Helper[]): Row[] {
  const ids = new Set(all.map((h) => h.id)), under = Map.groupBy(all, (h) => (h.parent && ids.has(h.parent) ? h.parent : '')), out: Row[] = [], seen = new Set<string>()
  const add = (parent: string, depth: number) => { for (const h of under.get(parent) ?? []) if (!seen.has(h.id)) { seen.add(h.id); out.push({ ...h, depth }); add(h.id, depth + 1) } }
  add('', 0)
  return out
}
const spent = (ms: number) => { const m = Math.round(ms / 60_000); return m < 1 ? `${Math.max(1, Math.round(ms / 1000))} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min` }
const took = (h: Helper) => (h.began ? spent(Math.max(0, (h.state === 'working' ? Date.now() : h.at) - h.began)) : '')

/** The agents that the running sessions started, looked at every few seconds. Null until the first look. */
export function useHelpers(sessions: Session[], now: Session | null) {
  const [all, setAll] = useState<Record<string, Helper[]> | null>(null)
  const ids = sessions.filter((s) => isAgent(s) && s.chatId && !s.remote && (s.id === now?.id || s.endedAt === null)).map((s) => s.id).join()
  useEffect(() => {
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const got = ids ? await bay.helpers(ids.split(',')).catch(() => ({})) : {}
        if (off) return
        setAll((was) => (JSON.stringify(was) === JSON.stringify(got) ? was : got))
      }
      timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [ids])
  return all
}

/** Under a session in the list: what it has working for it right now. */
export function Working({ all, now, onOpen, onAll }: { all: Helper[]; now: string | null; onOpen(h: Helper): void; onAll(): void }) {
  const rows = nested(all.filter((h) => h.state === 'working'))
  if (!rows.length) return null
  return (
    <div className="helpers" role="group" aria-label="Agents it started">
      {rows.slice(0, SHOWN).map((h) => (
        <button key={h.id} className="helper" aria-current={now === h.id ? true : undefined} style={{ paddingLeft: 12 + h.depth * 14 }} title={[h.title, h.doing].filter(Boolean).join('\n\n')} onClick={() => onOpen(h)}>
          <i className="dot working" /><span>{h.title || h.kind}</span><em>{took(h)}</em>
        </button>
      ))}
      {rows.length > SHOWN && <button className="helper more" onClick={onAll}><span>and {rows.length - SHOWN} more</span></button>}
    </div>
  )
}

/** Beside the terminal: every agent the chat started. */
export function Agents({ session, all, now, onOpen }: { session: Session; all: Helper[] | null; now: string | null; onOpen(h: Helper): void }) {
  const rows = nested(all ?? []), working = rows.filter((h) => h.state === 'working').length
  return (
    <div className="scroll agents">
      {!all ? <Skeleton label="Looking for agents" />
        : !rows.length ? <p>{session.agent === 'copilot' ? 'Copilot does not write down which agents it starts.' : 'Agents this chat starts are listed here, with what each is doing.'}</p>
        : <>
          <p>{working ? `${working} working, ` : ''}{rows.length - working} finished</p>
          {rows.map((h) => (
            <button key={h.id} className="agent-row" aria-current={now === h.id ? true : undefined} style={{ paddingLeft: 8 + h.depth * 16 }} title="Read what it said and did" onClick={() => onOpen(h)}>
              <i className={`dot ${DOT[h.state]}`} /><b>{h.title || h.kind}</b><em className={h.state}>{h.state === 'working' ? took(h) : [STATE[h.state], took(h)].filter(Boolean).join(', ')}</em>
              <span>{[h.title && h.kind, h.model].filter(Boolean).join(', ')}</span>
              {h.state === 'working' && h.doing && <span className="now">{h.doing}</span>}
            </button>
          ))}
        </>}
    </div>
  )
}
