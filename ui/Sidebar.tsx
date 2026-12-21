import { by, colorsOf, useColors } from './colors.ts'
import { ALL, icon, PAGES, type Page } from './pages.tsx'
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { Helper, Hit, Program, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { agentName, statusText, whatRuns } from './store.ts'
import { SHORT, type Place } from './useProjects.ts'
import { toldOf, toldOfPast, type Told } from './note.ts'
import { idOf, Links, Talking, Under, type Pair } from './Tree.tsx'
import { portText } from './Programs.tsx'
import { Skeleton } from './Skeleton.tsx'
import { barelyMoved, letGoOutside, pressed } from './Tabs.tsx'
import { titleOf } from './useOutside.ts'
import { Menu } from './Menu.tsx'
import { arrange, MODES, useSideOrder, type Mode, type Section } from './sideOrder.ts'

type Props = {
  /** Goes up each time a tab is clicked. */
  seek: number
  /** Projects with what runs and ran in them, the latest first. */
  places: Place[]
  /** The projects or their chats are still being read. */
  reading: boolean
  /** One session from each project that has its own window. Null in such a window, where projects cannot be moved out again. */
  apart: Session[] | null
  popped: string[]
  now: string | null
  narrow: boolean
  renaming: string | null
  onPick(id: string): void
  /** Shows the page of a project. */
  onPickProject(root: string): void
  onNew(folder?: string): void
  /** A page that is on screen instead of a session. */
  page: Page | null
  onPage(p: Page): void
  onToggle(): void
  onStartRename(id: string): void
  onRename(id: string, title: string | null): void
  /** Goes on with something from before. */
  onOpen(c: Hit): void
  /** Shows the history of one project. */
  onMore(root: string): void
  onShowWindow(pid: number): void
  /** Shows a chat that is open elsewhere, without moving it. */
  onWatch(c: RecentChat): void
  watched: string | null
  /** The project whose page is on screen, in lowercase. */
  shown: string | null
  /** The chat or session that is being opened right now. */
  opening: string | null
  onClose(s: Session): void
  /** The agents each session started. */
  helpers: Record<string, Helper[]> | null
  helper: string | null
  onHelper(s: Session, h: Helper | null): void
  /** Chats that talk to each other. */
  pairs: Pair[]
  /** Programs that run by themselves, by project. */
  programs: Map<string, Program[]>
  onPrograms(g: Place): void
  onProgram(x: Program): void
  /** The one whose page is on screen. */
  program: string | null
  onPopOut(id: string): void
  onMenu(e: MouseEvent, s: Session): void
  onPastMenu(e: MouseEvent, c: Hit): void
  /** Copies a note about a chat that another agent can be given. */
  onNote(t: Told): void
}

/** Projects that are always listed. Those where something is open come on top of that. */
const LISTED = 8, FOLDED = 'folded', MENU = ' menu'
export const ELSEWHERE = { open: 'Idle', working: 'Working' }
export const hostOf = (url: string) => { try { return new URL(url).host } catch { return null } }
const isCommand = (c: Hit) => c.agent === 'command' || c.agent === 'shell'
const OPENING = <em className="opening"><i className="spin" />Opening</em>
export const ago = (at: number) => {
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000))
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`
}

/** The parts of the list by state, and which states each one has. */
const STATES: [string, (s: Session['status']) => boolean][] = [['Needs you', (s) => s === 'needs-you'], ['Working', (s) => s === 'working'], ['Running', (s) => s === 'running' || s === 'quiet'], ['Idle', (s) => s === 'idle' || s === 'done' || s === 'ended']]
/** An empty shell somewhere is no news. One where something runs is. */
const working = (g: Place) => g.windows.filter((t) => t.agent || t.runs)
const OUT = <svg viewBox="0 0 16 16" aria-hidden><path d="M6.5 3.5h-3v9h9v-3M9 3h4v4M13 3 7.5 8.5" /></svg>

const COPY = <svg viewBox="0 0 16 16" aria-hidden><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 3.5v-1h-8v8h1" /></svg>

export function Sidebar(p: Props) {
  // a program is under what started it, when that is in the list
  const here = p.places.flatMap((g) => g.sessions), there = p.places.flatMap((g) => g.outside)
  const startedBy = (x: Program) => here.find((s) => x.chat && s.chatId === x.chat)?.id ?? (x.chat && there.some((c) => c.chatId === x.chat) ? x.chat : here.find((s) => s.id === x.session)?.id)
  const owned = Map.groupBy([...p.programs.values()].flat(), startedBy), left = (g: Place) => (p.programs.get(g.key) ?? []).filter((x) => !startedBy(x))
  const nameOf = (chat: string) => here.find((s) => s.chatId === chat)?.title ?? there.find((c) => c.chatId === chat)?.title
  const opened = (g: Place) => left(g).length > 0 || g.sessions.length > 0 || g.outside.length > 0 || working(g).length > 0
  useColors()
  const colors = colorsOf(p.places.filter((g) => g.root).map((g) => g.key))
  const flat = here, shown = p.places.filter((g, i) => opened(g) || (i < LISTED && g.past.length > 0))
  const [folded, setFolded] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(FOLDED) ?? '[]') } catch { return [] } })
  const fold = (key: string) => setFolded((l) => { const now = l.includes(key) ? l.filter((k) => k !== key) : [...l, key]; localStorage.setItem(FOLDED, JSON.stringify(now)); return now })
  const needy = flat.filter((s) => s.status === 'needs-you').length, busy = flat.filter((s) => s.status === 'working').length
  const [dragged, setDragged] = useState<string | null>(null)
  // how the projects are ordered, and a menu to change it or to do something with one project
  const side = useSideOrder(), o = side.order, byState = o.mode === 'state' && !p.narrow
  const [popup, setMenu] = useState<{ name: string; x: number; y: number; items: [string, () => void, boolean?][] } | null>(null)
  const [naming, setNaming] = useState<string | null>(null), [over, setOver] = useState<string | null>(null)
  const sections: Section<Place>[] = p.narrow ? [{ id: 'all', name: null, places: p.places.filter((g) => g.sessions.length) }] : arrange(shown, o)
  // pinned ones have their own order on top
  const seenKeys = sections.filter((x) => x.id !== 'pinned').flatMap((x) => x.places.map((g) => g.key))
  const groupOf = (key: string) => sections.find((x) => x.places.some((g) => g.key === key))?.id
  const at = (e: MouseEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(), key = !e.clientX && !e.clientY; return { x: key ? b.left + 12 : e.clientX, y: key ? b.bottom : e.clientY } }
  const orderMenu = (e: MouseEvent) => setMenu({ name: 'Order the list', ...at(e), items: [
    ...(Object.entries(MODES) as [Mode, [string, string]][]).map(([m, [name]]): [string, () => void, boolean] => [name, () => side.setMode(m), o.mode === m]),
    ...(o.mode === 'groups' ? [['New group', () => setNaming(side.addGroup('New group'))] as [string, () => void]] : [])
  ] })
  const projectMenu = (e: MouseEvent, g: Place) => {
    e.preventDefault()
    const pinned = o.pinned.includes(g.key), i = seenKeys.indexOf(g.key), mine = o.mode === 'yours'
    setMenu({ name: g.name, ...at(e), items: [
      [pinned ? 'Unpin' : 'Pin to the top', () => side.pin(g.key, !pinned)],
      ...(mine && i > 0 ? [['Move up', () => side.place(seenKeys, g.key, seenKeys[i - 1])] as [string, () => void]] : []),
      ...(mine && i < seenKeys.length - 1 ? [['Move down', () => side.place(seenKeys, g.key, seenKeys[i + 2] ?? null)] as [string, () => void]] : []),
      ...(o.mode === 'groups' ? [
        ...o.groups.filter((x) => x.id !== o.member[g.key]).map((x): [string, () => void] => [`Move to ${x.name}`, () => side.join(g.key, x.id)]),
        ...(o.member[g.key] && o.groups.some((x) => x.id === o.member[g.key]) ? [['Take out of the group', () => side.join(g.key, '')] as [string, () => void]] : []),
        ['New group with this project', () => setNaming(side.addGroup('New group', g.key))] as [string, () => void]
      ] : [])
    ] })
  }
  /** A project let go over another one goes before it. In an order that is not the person's own, dragging starts their own. */
  const dropOn = (e: DragEvent, before: string | null, group?: string) => {
    const root = e.dataTransfer.getData('application/x-shellbay-project')
    setOver(null)
    if (!root) return
    e.preventDefault()
    const key = root.toLowerCase()
    if (key === before) return
    side.place(seenKeys, key, before, o.mode === 'groups' ? (group === 'other' || group === 'pinned' ? '' : group) : undefined)
    if (o.mode !== 'yours' && o.mode !== 'groups') side.setMode('yours')
  }
  const dragOver = (e: DragEvent, id: string) => { if (e.dataTransfer.types.includes('application/x-shellbay-project')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== id) setOver(id) } }

  // the list follows what is on screen. After a click on a tab its project is shown from the top
  const nav = useRef<HTMLElement>(null), sought = useRef(p.seek)
  useEffect(() => {
    const byTab = sought.current !== p.seek, n = nav.current!
    sought.current = p.seek
    const one = n.querySelector<HTMLElement>('[aria-current=true]'), place = [...n.querySelectorAll<HTMLElement>('[data-key]')].find((x) => x.dataset.key === p.shown || (one && x.contains(one)) || x.querySelector('.project.on'))
    if (!place) return
    const box = n.getBoundingClientRect(), seen = (e: Element | null) => { const r = e?.getBoundingClientRect(); return !r || (r.top >= box.top - 1 && r.bottom <= box.bottom + 1) }
    const head = byTab || !one ? place.querySelector('header') : null
    if (seen(one) && seen(head)) return
    const top = place.getBoundingClientRect().top - box.top, low = one ? one.getBoundingClientRect().bottom - box.top : 0
    // a session far down in its project matters more than the name of the project
    n.scrollTo({ top: n.scrollTop + Math.max(top, low - box.height + 8) })
    // and again when the projects move, so the one on screen stays in sight
  }, [p.now, p.shown, p.program, p.seek, p.places.map((g) => g.key).join(' '), side.order])

  const released = (e: DragEvent, id: string) => {
    const at = letGoOutside(e)
    if (at) bay.popOut(id, at)
    else if (barelyMoved(e)) p.onPick(id)
    setDragged(null)
  }

  /** Ctrl+C, while the list has the keyboard. */
  const copies = (t: Told | null) => (e: KeyboardEvent) => { if (t && e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') { e.preventDefault(); e.stopPropagation(); p.onNote(t) } }

  const under = (id: string, title: string, s?: Session) => {
    const all = s && p.helpers?.[s.id] || [], key = `under ${id}`
    return <Under title={title} helpers={all} programs={owned.get(id) ?? []} shut={folded.includes(key)} onFold={() => fold(key)} now={p.helper} onOpen={(h) => s && p.onHelper(s, h)} onAll={() => s && p.onHelper(s, null)} program={p.program} onProgram={p.onProgram} />
  }

  const item = (s: Session) => {
    if (p.renaming === s.id && !p.narrow) return (
      <input key={s.id} className="rename" aria-label="Session title" autoFocus defaultValue={s.title} onFocus={(e) => e.target.select()} onBlur={(e) => p.onRename(s.id, e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') p.onRename(s.id, null) }} />
    )
    const told = toldOf(s)
    return (
      <div key={s.id} className="item">
      <button data-session={s.id} data-chat={s.chatId ?? undefined} aria-current={p.now === s.id} draggable className={`session ${dragged === s.id ? 'dragged' : ''}`}
        {...(p.narrow && { title: `${s.title}, ${statusText(s).toLowerCase()}`, 'aria-label': `${s.title}, ${statusText(s)}` })}
        onClick={() => p.onPick(s.id)} onDoubleClick={() => p.onStartRename(s.id)}
        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-shellbay', s.id); pressed(e); setDragged(s.id) }}
        onDragEnd={(e) => released(e, s.id)} onContextMenu={(e) => p.onMenu(e, s)} onKeyDown={copies(told)}>
        <i className={`dot ${s.status}`} />
        {!p.narrow && <>
          <b>{s.title}</b>
          <span className="under"><span><span className={s.remote ? undefined : by(s.agent)}>{whatRuns(s)}</span>{byState && `, ${s.project}`}{p.popped.includes(s.id) && ', in a separate window'}</span><em className={s.status}>{s.status === 'running' && s.url ? hostOf(s.url) : statusText(s)}</em></span>
          {s.asked && s.status === 'working' && <span className="doing">{s.asked}</span>}
          {s.note && (s.status === 'needs-you' || s.status === 'quiet') && <span className="ask">{s.note}</span>}
          <Talking chat={s.chatId} pairs={p.pairs} nameOf={nameOf} />
        </>}
      </button>
      {!p.narrow && (
        <span className="tools">
          {told && <button className="icon" tabIndex={-1} onClick={() => p.onNote(told)} aria-label={`Copy a note about ${s.title} for another agent`} title="Copy a note about this for another agent">{COPY}</button>}
          {!p.popped.includes(s.id) && <button className="icon" tabIndex={-1} onClick={() => p.onPopOut(s.id)} aria-label={`Move ${s.title} to its own window`} title="Move to its own window">{OUT}</button>}
          <button className="icon" tabIndex={-1} onClick={() => p.onClose(s)} aria-label={`Close ${s.title}`} title="Close (Ctrl+Shift+W)"><svg viewBox="0 0 16 16" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
        </span>
      )}
      {!p.narrow && under(s.id, s.title, s)}
      </div>
    )
  }

  const other = (c: RecentChat) => (
    <div key={c.chatId} className="item"><button data-chat={c.chatId} className="session out-one" aria-current={p.watched === c.chatId ? true : undefined} title={`Look at it in ${c.cwd}${c.asked ? `\n\nYou said: ${c.asked.slice(0, 300)}` : ''}`} onClick={() => p.onWatch(c)}>
      <i className={`dot ${c.elsewhere === 'working' ? 'working' : 'idle'}`} /><b>{c.title}</b>
      <span className="under"><span><span className={by(c.agent)}>{agentName(c)}</span>, {c.place === 'app' ? 'in the Claude app' : 'another terminal'}</span>{p.opening === c.chatId ? OPENING : <em className={c.elsewhere}>{ELSEWHERE[c.elsewhere ?? 'open']}</em>}</span>
      <Talking chat={c.chatId} pairs={p.pairs} nameOf={nameOf} />
    </button>{under(c.chatId, c.title)}</div>
  )
  const past = (c: Hit) => (
    <button key={c.chatId} className="session past-one" title={`${isCommand(c) ? 'Run again' : 'Continue'} in ${c.cwd}${c.asked ? `\n\nYou said: ${c.asked.slice(0, 300)}` : ''}`} onClick={() => p.onOpen(c)} onContextMenu={(e) => p.onPastMenu(e, c)} onKeyDown={copies(toldOfPast(c))}>
      <b>{c.title || 'Untitled'}</b>{p.opening === c.chatId ? OPENING : <em>{ago(c.at)}</em>}
    </button>
  )

  /** Only the icons of the menu. */
  const bare = p.narrow || folded.includes(MENU)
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
      <div className={`menu ${!p.narrow && folded.includes(MENU) ? 'small' : ''}`}>
        {menu.map((m) => (
          <button key={m.name} className={bare ? 'icon wide' : ''} aria-current={m.on ? 'page' : undefined} onClick={m.go} title={bare || m.keys ? `${m.name}${m.keys ? ` (${m.keys})` : ''}` : undefined} {...(bare && { 'aria-label': m.name })}>
            {m.icon}{!bare && <span>{m.name}</span>}
          </button>
        ))}
        {!p.narrow && <button className="icon wide turn-menu" aria-expanded={!bare} aria-label={bare ? 'Show the menu' : 'Make the menu small'} title={bare ? 'Show the menu' : 'Make the menu small'} onClick={() => fold(MENU)}>{icon(<path d={bare ? 'm4 6 4 4 4-4' : 'm4 10 4-4 4 4'} />)}</button>}
      </div>
      {!p.narrow && <div className="summary">
        {needy ? <button className="link needy" title="See what needs you" onClick={(e) => setMenu({ name: 'Needs you', ...at(e), items: flat.filter((s) => s.status === 'needs-you').map((s) => [`${s.title} (${s.project})`, () => p.onPick(s.id)]) })}>{`${needy} ${needy === 1 ? 'needs' : 'need'} you`}</button>
          : <span role="status">{!flat.length ? '' : busy ? `${busy} working` : 'Nothing needs you'}</span>}
        <button className="icon" aria-label="Order the list" title={`Order the list: ${MODES[o.mode][0]}`} onClick={orderMenu}><svg viewBox="0 0 16 16" aria-hidden><path d="M3 4h10M3 8h7M3 12h4" /></svg></button>
      </div>}
      <nav ref={nav}>
        {!p.narrow && p.pairs.length > 0 && <Links pairs={p.pairs} list={nav} />}
        {byState ? STATES.map(([name, has]) => { const l = flat.filter((s) => has(s.status)), out = has('working') ? p.places.flatMap((g) => g.outside.filter((c) => c.elsewhere === 'working')) : has('idle') ? p.places.flatMap((g) => g.outside.filter((c) => c.elsewhere !== 'working')) : []
          return l.length + out.length ? <section key={name} className="place by-state"><header className="side-group"><h2>{name}</h2><span>{l.length + out.length}</span></header>{l.map(item)}{out.map(other)}</section> : null })
        : sections.map((sec) => <div key={sec.id} className="side-section">{sec.name !== null && (
          <header className={`side-group ${over === `group ${sec.id}` ? 'drop-in' : ''}`} onDragOver={(e) => dragOver(e, `group ${sec.id}`)} onDragLeave={() => setOver(null)} onDrop={(e) => dropOn(e, sec.places[0]?.key ?? null, sec.id)}
            onContextMenu={(e) => { const g = o.groups.find((x) => x.id === sec.id); if (!g) return; e.preventDefault(); setMenu({ name: g.name, ...at(e), items: [['Rename the group', () => setNaming(g.id)], ['Delete the group', () => side.dropGroup(g.id)]] }) }}>
            {naming === sec.id ? <input className="rename" aria-label="Group name" autoFocus defaultValue={sec.name} onFocus={(e) => e.target.select()} onBlur={(e) => { if (e.target.value.trim()) side.renameGroup(sec.id, e.target.value.trim()); setNaming(null) }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setNaming(null) }} />
              : <h2 onDoubleClick={() => { if (o.groups.some((x) => x.id === sec.id)) setNaming(sec.id) }}>{sec.name}</h2>}
            {!sec.places.length && <span>Drag projects here</span>}
          </header>)}
        {sec.places.map((g) => {
          const shut = !p.narrow && folded.includes(g.key) && !g.sessions.some((s) => s.status === 'needs-you'), on = p.shown === g.key || g.sessions.some((s) => s.id === p.now)
          return (
            <section key={g.key} className={opened(g) ? 'place' : 'place quiet'} data-project={g.name} data-key={g.key} style={{ '--group': colors.get(g.key) } as CSSProperties}>
              {p.narrow ? <hr /> : (
                <header className={`${on ? 'on' : ''} ${over === g.key ? 'drop-before' : ''}`} title={g.root} draggable={!!g.root} onContextMenu={(e) => projectMenu(e, g)} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-shellbay-project', g.root); pressed(e) }} onDragOver={(e) => dragOver(e, g.key)} onDragLeave={() => setOver(null)} onDrop={(e) => dropOn(e, g.key, groupOf(g.key))} onDragEnd={(e) => { const at = letGoOutside(e); if (at && p.apart && g.sessions.length) bay.popProject(g.root, at); else if (g.root && barelyMoved(e)) p.onPickProject(g.root) }}>
                  <button className="icon fold" aria-expanded={!shut} aria-label={`${shut ? 'Show' : 'Hide'} what is in ${g.name}`} onClick={() => fold(g.key)}><svg viewBox="0 0 16 16" aria-hidden><path d="m6 4.5 4 3.5-4 3.5" /></svg></button>
                  {o.pinned.includes(g.key) && !p.narrow && <svg className="pinned" viewBox="0 0 16 16" role="img" aria-label="Pinned"><title>Pinned to the top</title><path d="M5.500 2.500h5M6.500 2.500v4L4 9.500h8l-2.500-3v-4M8 9.500v4.500" /></svg>}<h2><button className={`project ${on ? 'on' : ''}`} aria-current={p.shown === g.key ? 'page' : undefined} title={`Show everything in ${g.name}`} onClick={() => (g.root ? p.onPickProject(g.root) : fold(g.key))}>{g.name}</button></h2>
                  {shut && <span className="dots">{g.sessions.map((s) => <i key={s.id} className={`dot ${s.status}`} />)}{g.outside.map((c) => <i key={c.chatId} className={`dot ${c.elsewhere === 'working' ? 'working' : 'idle'}`} />)}</span>}
                  {p.apart && g.sessions.length > 0 && <button className="icon out" onClick={() => bay.popProject(g.root)} aria-label={`Move ${g.name} to its own window`} title={`Move ${g.name} to its own window`}>{OUT}</button>}
                  {g.root && <button className="icon" onClick={() => p.onNew(g.root)} aria-label={`New session in ${g.name}`} title={`New session in ${g.name}`}>+</button>}
                </header>
              )}
              {!shut && g.sessions.map(item)}
              {!p.narrow && !shut && <>
                {left(g).slice(0, 3).map((x) => (
                  <button key={idOf(x)} className="session out-one" aria-current={p.program === idOf(x) ? true : undefined} title={`See what it prints. It runs in the background in ${x.folder}`} onClick={() => p.onProgram(x)}>
                    <i className="dot running" /><b>{x.runs}</b><span className="under"><span>In the background</span><em>{portText(x)}</em></span>
                  </button>
                ))}
                {left(g).length > 3 && <button className="more" onClick={() => p.onPrograms(g)}>{left(g).length - 3} more running</button>}
                {g.outside.map(other)}
                {working(g).map((t) => (
                  <button key={t.pid} className="session out-one" title={`Show its window. It runs in ${t.folder}`} onClick={() => p.onShowWindow(t.pid)}>
                    <i className={`dot ${t.runs ? 'running' : 'idle'}`} /><b>{t.runs || titleOf(t)}</b><span className="under"><span><span className={by(t.agent)}>{t.agent ? agentName({ agent: t.agent }) : t.name}</span>, another terminal</span></span>
                  </button>
                ))}
                {g.past.slice(0, SHORT).map(past)}
                {g.past.length > SHORT && <button className="more" aria-label={`More from ${g.name}`} onClick={() => p.onMore(g.root)}>More</button>}
              </>}
            </section>
          )
        })}</div>)}
        {popup && <Menu name={popup.name} x={popup.x} y={popup.y} onClose={() => setMenu(null)}>{popup.items.map(([name, go, on]) => <button key={name} role={on === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={on} onClick={() => { setMenu(null); go() }}>{name}</button>)}</Menu>}
        {!p.narrow && p.reading && !shown.length && <Skeleton label="Looking for your projects" rows={5} />}
        {!p.narrow && p.places.length > 0 && <button className="all" onClick={() => p.onPage('search')}>View more</button>}
        {!p.narrow && !!p.apart?.length && (
          <section className="closed">
            <header><h2>In their own windows</h2></header>
            {p.apart.map((s) => <button key={s.projectRoot} className="session" title={s.projectRoot} onClick={() => bay.popProject(s.projectRoot)}><b>{s.project}</b></button>)}
          </section>
        )}
      </nav>
    </aside>
  )
}
