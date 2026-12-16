import { ALL, icon, PAGES, type Page } from './pages.tsx'
import { useState, type DragEvent, type ReactNode } from 'react'
import type { Helper, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { agentName, closedOnes, grouped, statusText, whatRuns, type State } from './store.ts'
import { Working } from './Agents.tsx'
import { Skeleton } from './Skeleton.tsx'
import { letGoOutside } from './Tabs.tsx'

type Props = {
  sessions: Session[]
  /** One session from each project that has its own window. Null in such a window, where projects cannot be moved out again. */
  apart: Session[] | null
  popped: string[]
  now: string | null
  narrow: boolean
  renaming: string | null
  onPick(id: string): void
  /** Shows the project's sessions as tabs. */
  onPickProject(root: string): void
  onNew(folder?: string): void
  /** A page that is on screen instead of a session. */
  page: Page | null
  onPage(p: Page): void
  onToggle(): void
  onStartRename(id: string): void
  onRename(id: string, title: string | null): void
  onReopen(s: Session): void
  /** How many sessions were cut off, here and in other terminals. */
  cut: number
  onCut(): void
  /** Moves the chats in other terminals here. */
  onGather(): void
  /** Chats that are not in shellBay yet. Null while they are being read. */
  recent: RecentChat[] | null
  update: State['update']
  /** Chats open in terminals outside shellBay. */
  outside: RecentChat[]
  onResume(c: RecentChat): void
  /** Shows a chat that is open elsewhere, without moving it. */
  onWatch(c: RecentChat): void
  watched: string | null
  /** The chat or session that is being opened right now. */
  opening: string | null
  onClose(s: Session): void
  /** The agents each session started. */
  helpers: Record<string, Helper[]> | null
  helper: string | null
  onHelper(s: Session, h: Helper | null): void
  onPopOut(id: string): void
  onMove(id: string, before: string | null): void
}

const RECENT = 5
export const ELSEWHERE = { open: 'Idle', working: 'Working' }
export const hostOf = (url: string) => { try { return new URL(url).host } catch { return null } }
const OPENING = <em className="opening"><i className="spin" />Opening</em>
const ago = (at: number) => {
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000))
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`
}

const OUT = <svg viewBox="0 0 16 16" aria-hidden><path d="M6.5 3.5h-3v9h9v-3M9 3h4v4M13 3 7.5 8.5" /></svg>

export function Sidebar(p: Props) {
  const groups = grouped(p.sessions), flat = groups.flatMap((g) => g.sessions), closed = closedOnes(p.sessions).slice(0, RECENT)
  const needy = flat.filter((s) => s.status === 'needs-you').length, busy = flat.filter((s) => s.status === 'working').length
  const [dragged, setDragged] = useState<string | null>(null), [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)

  const over = (e: DragEvent, id: string) => {
    if (!dragged) return
    e.preventDefault()
    const r = e.currentTarget.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2
    if (drop?.id !== id || drop.after !== after) setDrop({ id, after })
  }
  const dropped = () => {
    if (!dragged || !drop || drop.id === dragged) return
    const rest = flat.filter((s) => s.id !== dragged), i = rest.findIndex((s) => s.id === drop.id)
    p.onMove(dragged, (drop.after ? rest[i + 1]?.id : drop.id) ?? null)
  }
  const released = (e: DragEvent, id: string) => {
    const at = letGoOutside(e)
    if (at) bay.popOut(id, at)
    setDragged(null)
    setDrop(null)
  }

  const item = (s: Session) => {
    if (p.renaming === s.id && !p.narrow) return (
      <input key={s.id} className="rename" aria-label="Session title" autoFocus defaultValue={s.title} onFocus={(e) => e.target.select()} onBlur={(e) => p.onRename(s.id, e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') p.onRename(s.id, null) }} />
    )
    const mark = drop?.id === s.id && dragged !== s.id ? (drop.after ? 'drop-after' : 'drop-before') : ''
    return (
      <div key={s.id} className="item">
      <button data-session={s.id} aria-current={p.now === s.id} draggable className={`session ${dragged === s.id ? 'dragged' : ''} ${mark}`}
        {...(p.narrow && { title: `${s.title}, ${statusText(s).toLowerCase()}`, 'aria-label': `${s.title}, ${statusText(s)}` })}
        onClick={() => p.onPick(s.id)} onDoubleClick={() => p.onStartRename(s.id)}
        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-shellbay', s.id); setDragged(s.id) }}
        onDragOver={(e) => over(e, s.id)} onDrop={(e) => { e.preventDefault(); dropped() }} onDragEnd={(e) => released(e, s.id)}>
        <i className={`dot ${s.status}`} />
        {!p.narrow && <>
          <b>{s.title}</b>
          <span className="under"><span>{whatRuns(s)}{p.popped.includes(s.id) && ', own window'}</span><em className={s.status}>{s.status === 'running' && s.url ? hostOf(s.url) : statusText(s)}</em></span>
          {s.asked && s.status === 'working' && <span className="doing">{s.asked}</span>}
          {s.note && (s.status === 'needs-you' || s.status === 'quiet') && <span className="ask">{s.note}</span>}
        </>}
      </button>
      {!p.narrow && (
        <span className="tools">
          {!p.popped.includes(s.id) && <button className="icon" tabIndex={-1} onClick={() => p.onPopOut(s.id)} aria-label={`Move ${s.title} to its own window`} title="Move to its own window">{OUT}</button>}
          <button className="icon" tabIndex={-1} onClick={() => p.onClose(s)} aria-label={`Close ${s.title}`} title="Close (Ctrl+Shift+W)"><svg viewBox="0 0 16 16" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
        </span>
      )}
      {!p.narrow && p.helpers?.[s.id] && <Working all={p.helpers[s.id]} now={p.helper} onOpen={(h) => p.onHelper(s, h)} onAll={() => p.onHelper(s, null)} />}
      </div>
    )
  }

  const chat = (c: RecentChat) => (
    <button key={c.chatId} className="session" aria-current={c.elsewhere && p.watched === c.chatId ? true : undefined} title={`${c.elsewhere ? 'Look at it' : 'Continue'} in ${c.cwd}${c.asked ? `\n\nLast asked: ${c.asked.slice(0, 300)}` : ''}`} onClick={() => (c.elsewhere ? p.onWatch(c) : p.onResume(c))}>
      <b>{c.title}</b><span className="under"><span><b className="in">{c.project}</b>, {agentName(c)}</span>{p.opening === c.chatId ? OPENING : <em className={c.elsewhere}>{c.elsewhere ? ELSEWHERE[c.elsewhere] : ago(c.at)}</em>}</span>
    </button>
  )

  const menu: { name: string; keys?: string; icon: ReactNode; on?: boolean; go(): void }[] = [
    { name: 'New session', keys: 'Ctrl+Shift+N', icon: icon(<path d="M8 2.5v11M2.5 8h11" />), go: () => p.onNew() },
    ...ALL.map((x) => ({ name: PAGES[x].name, keys: PAGES[x].keys, icon: PAGES[x].icon, on: p.page === x, go: () => p.onPage(x) }))
  ]
  const toggle = p.narrow ? 'Show the list' : 'Collapse the list'
  return (
    <aside className={p.narrow ? 'narrow' : ''} aria-label="Sessions">
      <div className="strip">
        <button className="icon" onClick={p.onToggle} aria-label={toggle} title={`${toggle} (Ctrl+B)`}>
          <svg viewBox="0 0 16 16" aria-hidden><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M6 2.5v11" /></svg>
        </button>
      </div>
      <div className="menu">
        {menu.map((m) => (
          <button key={m.name} className={p.narrow ? 'icon wide' : ''} aria-current={m.on ? 'page' : undefined} onClick={m.go} title={p.narrow || m.keys ? `${m.name}${m.keys ? ` (${m.keys})` : ''}` : undefined} {...(p.narrow && { 'aria-label': m.name })}>
            {m.icon}{!p.narrow && <span>{m.name}</span>}
          </button>
        ))}
      </div>
      {!p.narrow && flat.length > 0 && <p className="summary" role="status">{needy ? `${needy} ${needy === 1 ? 'needs' : 'need'} you` : busy ? `${busy} working` : 'Nothing needs you'}</p>}
      {!p.narrow && p.cut > 0 && <button className="reopen" disabled={!!p.opening} onClick={p.onCut}>Reopen the {p.cut === 1 ? 'session' : `${p.cut} sessions`} you had open</button>}
      <nav>
        {groups.map((g) => (
          <section key={g.root}>
            {p.narrow ? <hr /> : (
              <header title={g.root} draggable={!!p.apart} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-shellbay-project', g.root) }} onDragEnd={(e) => { const at = letGoOutside(e); if (at) bay.popProject(g.root, at) }}>
                <h2><button className={`project ${g.sessions.some((s) => s.id === p.now) ? 'on' : ''}`} onClick={() => p.onPickProject(g.root)}>{g.name}</button></h2>
                {p.apart && <button className="icon out" onClick={() => bay.popProject(g.root)} aria-label={`Move ${g.name} to its own window`} title={`Move ${g.name} to its own window`}>{OUT}</button>}
                <button className="icon" onClick={() => p.onNew(g.root)} aria-label={`New session in ${g.name}`} title={`New session in ${g.name}`}>+</button>
              </header>
            )}
            {g.sessions.map(item)}
          </section>
        ))}
        {!p.narrow && !!p.apart?.length && (
          <section className="closed">
            <header><h2>In their own windows</h2></header>
            {p.apart.map((s) => <button key={s.projectRoot} className="session" title={s.projectRoot} onClick={() => bay.popProject(s.projectRoot)}><b>{s.project}</b></button>)}
          </section>
        )}
        {!p.narrow && closed.length > 0 && (
          <section className="closed">
            <header><h2>Recently closed</h2></header>
            {closed.map((s) => (
              <button key={s.id} className="session" title={`Reopen in ${s.cwd}`} onClick={() => p.onReopen(s)}>
                <b>{s.title}</b><span className="under"><span><b className="in">{s.project}</b>, {whatRuns(s)}</span>{p.opening === s.id && OPENING}</span>
              </button>
            ))}
          </section>
        )}
        {!p.narrow && p.outside.length > 0 && (
          <section className="closed outside">
            <header><h2>Open outside this app</h2><button className="gather" title="Move these chats into shellBay" onClick={p.onGather}>Bring in</button></header>
            {p.outside.map(chat)}
          </section>
        )}
        {!p.narrow && p.recent?.length !== 0 && (
          <section className="closed">
            <header><h2>Recent chats</h2></header>
            {p.recent ? <>{p.recent.map(chat)}<button className="more" onClick={() => p.onPage('history')}>More</button></> : <Skeleton label="Looking for recent chats" rows={5} title={false} />}
          </section>
        )}
      </nav>
      {p.update && (p.narrow ? <button className="icon wide update" onClick={() => bay.installUpdate()} aria-label={`Update to ${p.update.version}`} title={`Update to ${p.update.version}. Your sessions keep running.`}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" /></svg></button>
        : <div className="update"><span><b>Version {p.update.version} is ready</b>{p.update.failed ? 'It could not be installed. Try again.' : 'Your sessions keep running'}</span><button className="main" onClick={() => bay.installUpdate()}>Update</button></div>)}
    </aside>
  )
}
