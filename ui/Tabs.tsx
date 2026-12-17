import { Fragment, useEffect, useRef, useState, type DragEvent } from 'react'
import type { Session } from '../shared/types.ts'
import { PAGES, type Page } from './pages.tsx'
import { agentName, projectKey, statusText } from './store.ts'

type Props = {
  /** Every open session, project by project. */
  sessions: Session[]
  now: string
  /** A window with one session: its tab cannot be moved or closed, and nothing can be added. */
  alone: boolean
  onPick(id: string): void
  onClose(s: Session): void
  onMove(id: string, before: string | null): void
  onNew(): void
  /** Tabs that are not a session, such as History. */
  pages: Page[]
  page: Page | null
  onPage(p: Page): void
  /** The project that has a page now. */
  project: string | null
  /** What the program runs that has a page now. */
  program: string | null
  /** Shows the page of a project. */
  onProject(root: string): void
  onClosePage(p: Page): void
}

/** Where something was let go, when that was outside this window. */
export function letGoOutside(e: DragEvent) {
  const w = window, outside = e.screenX < w.screenX || e.screenY < w.screenY || e.screenX > w.screenX + w.outerWidth || e.screenY > w.screenY + w.outerHeight
  return outside && e.dataTransfer.dropEffect === 'none' ? { x: e.screenX, y: e.screenY } : null
}

let from = { x: 0, y: 0 }
/** Notes where a drag began. */
export const pressed = (e: DragEvent) => { from = { x: e.screenX, y: e.screenY } }
/** A hand that moves a little while clicking starts a drag. It was still a click. */
export const barelyMoved = (e: DragEvent) => e.dataTransfer.dropEffect === 'none' && Math.hypot(e.screenX - from.x, e.screenY - from.y) < 16

export function Tabs(p: Props) {
  const strip = useRef<HTMLDivElement>(null), [dragged, setDragged] = useState<string | null>(null), [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  /** Brings the whole tab into view, with its close button. */
  // in braces: scrolling gives back a promise, which is nothing an effect may return
  const whole = () => { void strip.current?.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }
  useEffect(whole, [p.now, p.sessions.length, p.page, p.pages.length, p.project, p.program])

  // arrows show on the side where there are more tabs than fit
  const [more, setMore] = useState({ left: false, right: false })
  const look = () => { const s = strip.current; if (s) setMore((was) => { const left = s.scrollLeft > 2, right = s.scrollLeft + s.clientWidth < s.scrollWidth - 2; return was.left === left && was.right === right ? was : { left, right } }) }
  useEffect(() => { const o = new ResizeObserver(() => { whole(); look() }); // also when the arrows take some of the room
    o.observe(strip.current!); return () => o.disconnect() }, [])
  useEffect(look)
  const turn = (way: number) => strip.current?.scrollBy({ left: way * strip.current.clientWidth * 0.8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  const arrow = (way: -1 | 1) => <button className="icon turn" tabIndex={-1} disabled={way < 0 ? !more.left : !more.right} aria-label={way < 0 ? 'Earlier tabs' : 'Later tabs'} title={way < 0 ? 'Earlier tabs' : 'Later tabs'} onClick={() => turn(way)}><svg viewBox="0 0 16 16" aria-hidden><path d={way < 0 ? 'M10 3.5 5.5 8l4.500 4.500' : 'M6 3.500 10.500 8 6 12.500'} /></svg></button>

  const over = (e: DragEvent, id: string) => {
    // a session stays in its project
    const from = p.sessions.find((s) => s.id === dragged), to = p.sessions.find((s) => s.id === id)
    if (!from || !to || projectKey(from) !== projectKey(to)) return
    e.preventDefault()
    const r = e.currentTarget.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2
    if (drop?.id !== id || drop.after !== after) setDrop({ id, after })
  }
  const dropped = () => {
    if (!dragged || !drop || drop.id === dragged) return
    const key = projectKey(p.sessions.find((s) => s.id === dragged)!), rest = p.sessions.filter((s) => s.id !== dragged && projectKey(s) === key), i = rest.findIndex((s) => s.id === drop.id)
    p.onMove(dragged, (drop.after ? rest[i + 1]?.id : drop.id) ?? null)
  }
  const called = (x: Page) => (x === 'project' && p.project) || (x === 'program' && p.program) || PAGES[x].name
  const name = p.sessions.find((s) => s.id === p.now)?.project, several = new Set(p.sessions.map(projectKey)).size > 1
  return (
    <>
      {(more.left || more.right) && arrow(-1)}
      <div className="tabs" onScroll={look} role="tablist" aria-label="Tabs" ref={strip} onWheel={(e) => { if (strip.current) strip.current.scrollLeft += e.deltaY + e.deltaX }}>
        {p.sessions.map((s, i) => (
          <Fragment key={s.id}>
          {several && (i === 0 || projectKey(p.sessions[i - 1]) !== projectKey(s)) && <button className={`of ${s.project === name ? 'on' : ''}`} tabIndex={-1} title={`Show the project ${s.projectRoot}`} onClick={() => p.onProject(s.projectRoot)}>{s.project}</button>}
          <div role="presentation" className={`tab ${s.id === p.now ? 'on' : ''} ${dragged === s.id ? 'dragged' : ''} ${drop?.id === s.id && dragged !== s.id ? (drop.after ? 'after' : 'before') : ''}`}
            draggable={!p.alone} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-shellbay', s.id); pressed(e); setDragged(s.id) }}
            onDragOver={(e) => over(e, s.id)} onDrop={(e) => { e.preventDefault(); dropped() }} onDragEnd={(e) => { const at = letGoOutside(e); if (at) bay.popOut(s.id, at); else if (barelyMoved(e)) p.onPick(s.id); setDragged(null); setDrop(null) }}
            onAuxClick={(e) => { if (e.button === 1 && !p.alone) p.onClose(s) }}>
            <button role="tab" aria-selected={s.id === p.now} title={`${s.title}\n${agentName(s)}, ${statusText(s).toLowerCase()}`} onClick={() => { whole(); p.onPick(s.id) }}><i className={`dot ${s.status}`} />{s.title}</button>
            {!p.alone && <button className="icon" tabIndex={-1} aria-label={`Close ${s.title}`} title="Close (Ctrl+Shift+W)" onClick={() => p.onClose(s)}><svg viewBox="0 0 16 16" aria-hidden><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>}
          </div>
          </Fragment>
        ))}
        {p.pages.map((x) => (
          <div key={x} role="presentation" className={`tab ${p.page === x ? 'on' : ''}`} onAuxClick={(e) => { if (e.button === 1) p.onClosePage(x) }}>
            <button role="tab" aria-selected={p.page === x} title={called(x)} onClick={() => { whole(); p.onPage(x) }}>{PAGES[x].icon}{called(x)}</button>
            <button className="icon" tabIndex={-1} aria-label={`Close ${called(x)}`} title="Close" onClick={() => p.onClosePage(x)}><svg viewBox="0 0 16 16" aria-hidden><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
          </div>
        ))}
      </div>
      {(more.left || more.right) && arrow(1)}
      {!p.alone && <button className="icon add" aria-label={name ? `New session in ${name}` : 'New session'} title={`New session${name ? ` in ${name}` : ''} (Ctrl+Shift+N)`} onClick={p.onNew}>+</button>}
    </>
  )
}
