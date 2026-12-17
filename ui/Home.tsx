import { useEffect, useState } from 'react'
import type { Hit, Moment, OutsideTerminal, RecentChat } from '../shared/bridge.ts'
import type { Was } from './Cut.tsx'
import { ago, ELSEWHERE } from './Sidebar.tsx'
import { agentName, statusText, whatRuns } from './store.ts'
import { titleOf } from './useOutside.ts'
import { SHORT, type Place } from './useProjects.ts'

type Props = {
  hidden: boolean; places: Place[]
  /** What was open when the PC went off. */
  cut: Was[]; onCut(): void; onReopenAll(): void
  opening: string | null
  onPick(id: string): void; onWatch(c: RecentChat): void; onShow(t: OutsideTerminal): void; onOpen(c: Hit): void; onOpenAll(all: Hit[]): void
  onMore(root: string): void; onGather(): void; onNew(folder?: string): void
}
const RECENT = 9
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** What is going on, project by project: what stopped, what runs here and in other terminals, and what was done lately. */
export function Home({ hidden, places, cut, onCut, onReopenAll, opening, onPick, onWatch, onShow, onOpen, onOpenAll, onMore, onGather, onNew }: Props) {
  const open = places.filter((p) => p.sessions.length || p.outside.length || p.windows.length), lately = places.filter((p) => !open.includes(p)).slice(0, RECENT)
  const here = places.some((p) => p.sessions.length), outside = places.flatMap((p) => p.outside), needy = places.flatMap((p) => p.sessions).filter((s) => s.status === 'needs-you').length
  const projects = new Set(cut.map((w) => w.root.toLowerCase())).size, busy = cut.filter((w) => w.working).length
  // with nothing open, the last time something was is worth going back to
  const [last, setLast] = useState<Moment | null>(null), idle = !here && !cut.length
  useEffect(() => { if (!hidden && idle) void bay.history('moments', { limit: 1 }).then((l: Moment[]) => setLast(l[0] ?? null), () => {}) }, [hidden, idle])
  const before = idle && last ? last.items.filter((c) => !outside.some((o) => o.chatId === c.chatId)) : []
  return (
    <div className="page home" hidden={hidden}>
      {cut.length > 0 && (
        <section className="was-open" role="status">
          <div>
            <h2>Reopen what you had open?</h2>
            <p>{many(cut.length, 'session')} in {many(projects, 'project')} stopped when the PC or shellBay did.{busy > 0 && ` ${busy} ${busy === 1 ? 'was' : 'were'} still working.`}</p>
          </div>
          <button onClick={onCut}>Choose</button>
          <button className="main" disabled={!!opening} onClick={onReopenAll}>Reopen all</button>
        </section>
      )}
      {before.length > 0 && (
        <section className="was-open">
          <div>
            <h2>Load your last session?</h2>
            <p>{before.slice(0, 3).map((c) => c.title).join(', ')}{before.length > 3 && ` and ${before.length - 3} more`}</p>
          </div>
          <button className="main" disabled={!!opening} onClick={() => onOpenAll(before)}>{before.length === 1 ? 'Load it' : `Load all ${before.length}`}</button>
        </section>
      )}
      <section>
        {open.length ? <header><h2>Open now{needy > 0 && <em>{needy} {needy === 1 ? 'needs' : 'need'} you</em>}</h2>{outside.some((c) => !c.auto) && <button onClick={onGather}>Bring them in</button>}<button className={here ? '' : 'main'} onClick={() => onNew()}>New session</button></header>
          : <div className="start"><h2>Start a session</h2><p>Run Claude, Codex, Copilot or any command. It keeps running when you close this window.</p><button className="main" onClick={() => onNew()}>New session</button></div>}
        <div className="cards">
          {open.map((p) => (
            <div key={p.key} className="card">
              <h3 title={p.root}>{p.name}</h3>
              {p.sessions.map((s) => (
                <button key={s.id} className="one" title={s.cwd} onClick={() => onPick(s.id)}>
                  <i className={`dot ${s.status}`} /><b>{s.title}</b><em className={s.status}>{statusText(s)}</em>
                  <span>{s.status === 'needs-you' && s.note ? s.note : s.asked || whatRuns(s)}</span>
                </button>
              ))}
              {p.outside.length + p.windows.length > 0 && <h4>In other terminals</h4>}
              {p.outside.map((c) => (
                <button key={c.chatId} className="one" title={`Look at it, in ${c.cwd}`} onClick={() => onWatch(c)}>
                  <i className={`dot ${c.elsewhere === 'working' ? 'working' : 'idle'}`} /><b>{c.title}</b><em className={c.elsewhere}>{c.elsewhere && ELSEWHERE[c.elsewhere]}</em>
                  <span>{c.auto ? 'Started by a script or schedule' : c.asked || agentName(c)}</span>
                </button>
              ))}
              {p.windows.map((t) => (
                <button key={t.pid} className="one" title="Show its window" onClick={() => onShow(t)}>
                  <i className={`dot ${t.runs ? 'running' : 'idle'}`} /><b>{t.runs || titleOf(t)}</b><em>{t.agent ? agentName({ agent: t.agent }) : t.name}</em>
                </button>
              ))}
            </div>
          ))}
        </div>
      </section>
      {lately.length > 0 && (
        <section>
          <header><h2>Recent projects</h2></header>
          <div className="cards">
            {lately.map((p) => (
              <div key={p.key} className="card">
                <h3 title={p.root}>{p.name}<button className="link" onClick={() => onMore(p.root)} aria-label={`More from ${p.name}`}>More</button></h3>
                {p.past.slice(0, SHORT).map((c) => <button key={c.chatId} className="one past-one" title={c.asked ? `Last asked: ${c.asked.slice(0, 300)}` : c.cwd} onClick={() => onOpen(c)}><b>{c.title || 'Untitled'}</b><em>{opening === c.chatId ? 'Opening' : ago(c.at)}</em></button>)}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
