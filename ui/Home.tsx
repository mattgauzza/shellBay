import { useEffect, useState } from 'react'
import type { RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import type { Was } from './Cut.tsx'
import { ELSEWHERE } from './Sidebar.tsx'
import { agentName, grouped, statusText, whatRuns } from './store.ts'
import { titleOf, useOutside } from './useOutside.ts'

type Props = {
  hidden: boolean; sessions: Session[]
  /** What was open when the PC went off. */
  cut: Was[]; onCut(): void; onReopenAll(): void
  /** Chats in other terminals. */
  outside: RecentChat[]; onWatch(c: RecentChat): void; onGather(): void
  opening: string | null; onPick(id: string): void; onNew(folder?: string): void; onError(text: string): void
}

/** What is going on, in one place: what stopped, what runs here, and what runs in other terminals. */
export function Home({ hidden, sessions, cut, onCut, onReopenAll, outside, onWatch, onGather, opening, onPick, onNew, onError }: Props) {
  const terminals = useOutside(hidden), groups = grouped(sessions), needy = sessions.filter((s) => s.open && s.status === 'needs-you').length
  const known = new Set(outside.map((c) => c.chatId)), others = (terminals ?? []).filter((t) => t.window && !(t.chat && known.has(t.chat)))
  const projects = new Set(cut.map((w) => w.root.toLowerCase())).size, busy = cut.filter((w) => w.working).length
  // null in a copy that is not installed
  const [start, setStart] = useState<boolean | null>(null), [menu, setMenu] = useState<boolean | null>(null)
  useEffect(() => { if (hidden) return; void bay.withWindows().then(setStart, () => {}); void bay.inExplorer().then(setMenu, () => {}) }, [hidden])
  const show = (pid: number) => void bay.showWindow(pid).then((ok) => { if (!ok) onError('Its window could not be brought forward') }, (e) => onError(e.message))
  return (
    <div className="page home" hidden={hidden}>
      {cut.length > 0 && (
        <section className="was-open" role="status">
          <div>
            <h2>Reopen what you had open?</h2>
            <p>{cut.length} {cut.length === 1 ? 'session' : 'sessions'} in {projects} {projects === 1 ? 'project' : 'projects'} stopped when the PC or shellBay did.{busy > 0 && ` ${busy} ${busy === 1 ? 'was' : 'were'} still working.`}</p>
          </div>
          <button onClick={onCut}>Choose</button>
          <button className="main" disabled={!!opening} onClick={onReopenAll}>Reopen all</button>
        </section>
      )}
      <section>
        {groups.length ? <header><h2>In shellBay{needy > 0 && <em>{needy} {needy === 1 ? 'needs' : 'need'} you</em>}</h2><button onClick={() => onNew()}>New session</button></header>
          : <div className="start"><h2>Start a session</h2><p>Run Claude, Codex, Copilot or any command. It keeps running when you close this window.</p><button className="main" onClick={() => onNew()}>New session</button></div>}
        <div className="cards">
          {groups.map((g) => (
            <div key={g.root} className="card">
              <h3 title={g.root}>{g.name}</h3>
              {g.sessions.map((s) => (
                <button key={s.id} className="one" title={s.cwd} onClick={() => onPick(s.id)}>
                  <i className={`dot ${s.status}`} /><b>{s.title}</b><em className={s.status}>{statusText(s)}</em>
                  <span>{s.status === 'needs-you' && s.note ? s.note : s.asked || whatRuns(s)}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </section>
      {(outside.length > 0 || others.length > 0) && (
        <section>
          <header><h2>In other terminals</h2>{outside.length > 0 && <button onClick={onGather}>Bring them in</button>}</header>
          <div className="cards">
            {[...Map.groupBy(outside, (c) => c.projectRoot.toLowerCase()).values()].map((l) => (
              <div key={l[0].projectRoot} className="card">
                <h3 title={l[0].projectRoot}>{l[0].project}</h3>
                {l.map((c) => (
                  <button key={c.chatId} className="one" title={`Look at it, in ${c.cwd}`} onClick={() => onWatch(c)}>
                    <i className={`dot ${c.elsewhere === 'working' ? 'working' : 'idle'}`} /><b>{c.title}</b><em className={c.elsewhere}>{c.elsewhere && ELSEWHERE[c.elsewhere]}</em>
                    <span>{c.asked || agentName(c)}</span>
                  </button>
                ))}
              </div>
            ))}
            {others.length > 0 && (
              <div className="card">
                <h3>Other windows</h3>
                {others.map((t) => (
                  <button key={t.pid} className="one" title="Show its window" onClick={() => show(t.pid)}>
                    <i className={`dot ${t.runs ? 'running' : 'idle'}`} /><b>{t.runs || titleOf(t)}</b><em>{t.agent ? agentName({ agent: t.agent }) : t.name}</em>
                    <span>{t.folder ?? ''}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
      {menu !== null && <label className="check"><input type="checkbox" checked={menu} onChange={(e) => void bay.inExplorer(e.target.checked).then(setMenu, () => {})} />Show "Open this project in shellBay" when you right-click a folder</label>}
      {start !== null && <label className="check"><input type="checkbox" checked={start} onChange={(e) => void bay.withWindows(e.target.checked).then(setStart, () => {})} />Open shellBay when Windows starts, so it knows what was open if the PC goes off</label>}
    </div>
  )
}
