import { useEffect, useRef, useState } from 'react'
import type { Limit } from './limits.ts'

const when = (t: number) => { const d = new Date(t), today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }
const level = (p: number) => (p >= 90 ? 'high' : p >= 70 ? 'some' : 'low')

/** How much of its plan an agent has used: a ring with the fullest limit, and a card with each one. */
export function Limits({ limits, who, onAll }: { limits: Limit[]; who: string; onAll?(): void }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }, key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('mousedown', away); addEventListener('keydown', key)
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', key) }
  }, [open])
  if (!limits.length) return null
  const most = limits.reduce((a, b) => (b.used > a.used ? b : a)), r = 7, c = 2 * Math.PI * r
  return (
    <div className="limits" ref={box}>
      <button className={`ring ${level(most.used)}`} aria-expanded={open} aria-label={`${who}'s plan: ${Math.round(most.used)}% of the ${most.name.toLowerCase()} used`} title={`${Math.round(most.used)}% of the ${most.name.toLowerCase()} used`} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 18 18" aria-hidden><circle cx="9" cy="9" r={r} /><circle cx="9" cy="9" r={r} strokeDasharray={`${(Math.min(100, most.used) / 100) * c} ${c}`} /></svg>
      </button>
      {open && (
        <section className="limits-card" role="dialog" aria-label={`${who}'s plan limits`}>
          <header><span>Plan usage limits · {who}</span>{onAll && <button className="link" onClick={() => { setOpen(false); onAll() }}>See all</button>}</header>
          {limits.map((l) => (
            <div key={l.name} className="limit">
              <div><b>{l.name}</b><span>{l.count ?? (l.resets ? `Resets at ${when(l.resets)}` : '')}</span><span>{Math.round(l.used)}%</span></div>
              <div className={`meter ${level(l.used)}`}><i style={{ width: `${Math.min(100, l.used)}%` }} /></div>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
