// A row of tabs that keep their width: when they do not all fit, the row scrolls, with arrows at its ends, as the tabs at the top do.
import { useEffect, useRef, useState, type ReactNode } from 'react'

export function TabRow({ label, now, children }: { label: string; /** The chosen tab, kept in view. */ now: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null), [more, setMore] = useState({ left: false, right: false })
  const look = () => { const r = row.current; if (r) setMore((was) => { const left = r.scrollLeft > 2, right = r.scrollLeft + r.clientWidth < r.scrollWidth - 2; return was.left === left && was.right === right ? was : { left, right } }) }
  /** The chosen tab. A web page's has its close button beside its name. */
  const picked = () => { const on = row.current?.querySelector<HTMLElement>('[aria-pressed=true]'); return on?.closest<HTMLElement>('.browser-tab') ?? on }
  /** The chosen tab is kept whole in view: when chosen, when the row opens or changes width, and when the arrows take some of its room. */
  const keep = () => {
    const r = row.current, b = picked()
    if (!r || !b) return
    const left = b.offsetLeft - r.offsetLeft, right = left + b.offsetWidth
    if (left < r.scrollLeft) r.scrollLeft = left - 8
    else if (right > r.scrollLeft + r.clientWidth) r.scrollLeft = right - r.clientWidth + 8
  }
  useEffect(() => { const o = new ResizeObserver(() => { keep(); look() }); o.observe(row.current!); return () => o.disconnect() }, [])
  useEffect(look)
  const over = more.left || more.right
  useEffect(keep, [now, over])
  // a web page's tab grows when its name comes
  useEffect(() => { const b = picked(); if (!b) return; const o = new ResizeObserver(keep); o.observe(b); return () => o.disconnect() }, [now])
  const turn = (way: number) => row.current?.scrollBy({ left: way * row.current.clientWidth * 0.8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  const arrow = (way: -1 | 1) => <button className="icon turn" tabIndex={-1} disabled={way < 0 ? !more.left : !more.right} aria-label={way < 0 ? 'Earlier tabs' : 'Later tabs'} title={way < 0 ? 'Earlier tabs' : 'Later tabs'} onClick={() => turn(way)}><svg viewBox="0 0 16 16" aria-hidden><path d={way < 0 ? 'M10 3.5 5.5 8l4.500 4.500' : 'M6 3.500 10.500 8 6 12.500'} /></svg></button>
  return <div className="tab-row">{over && arrow(-1)}<div className="views" role="group" aria-label={label} ref={row} onScroll={look} onWheel={(e) => { if (row.current) row.current.scrollLeft += e.deltaY + e.deltaX }}>{children}</div>{over && arrow(1)}</div>
}
