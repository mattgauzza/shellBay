import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Used } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import type { Limit } from './limits.ts'

const when = (t: number) => { const d = new Date(t), today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }
const level = (p: number) => (p >= 90 ? 'high' : p >= 70 ? 'some' : 'low')
export const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.0', '')}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n))

/** One thing that fills up: its name, what to know about it, how full it is, and a bar. */
const Fill = ({ name, note, used }: { name: string; note: string; used: number }) => (
  <div className="limit">
    <div><b>{name}</b><span>{note}</span><span>{Math.round(used)}%</span></div>
    <div className={`meter ${level(used)}`}><i style={{ width: `${Math.min(100, used)}%` }} /></div>
  </div>
)
export const LimitList = ({ limits }: { limits: Limit[] }) => <>{limits.map((l) => <Fill key={l.name} name={l.name} used={l.used} note={l.count ?? (l.over ? `Started over at ${when(l.over)}` : l.resets ? `Resets at ${when(l.resets)}` : '')} />)}</>

/** How much of what its model can hold a chat has filled, in percent. Null when its agent did not say how much that is. */
export const fullOf = (s: Pick<Session, 'fits'>, u: Used | null) => { const fits = u?.fits ?? s.fits; return fits && u && u.context !== null ? Math.min(100, (u.context / fits) * 100) : null }
export function ContextFacts({ s, used: u }: { s: Session; used: Used }) {
  const full = fullOf(s, u), fits = u.fits ?? s.fits
  return <>
    {full !== null ? <Fill name="Context full" note={`${count(u.context!)} of ${count(fits!)} tokens`} used={full} /> : u.context !== null && <div className="limit"><div><b>In its context</b><span>{count(u.context)} tokens</span></div></div>}
    <div className="trio"><div><strong>{count(u.sent)}</strong><span>sent new</span></div><div><strong>{count(u.again)}</strong><span>from cache</span></div><div><strong>{count(u.written)}</strong><span>written</span></div></div>
  </>
}

/** A ring that shows how full something is, and a card with more when it is clicked. */
function Ring({ used, says, title, label, onAll, children }: { used: number; /** The ring in words. */ says: string; title: string; label: string; onAll?(): void; children: ReactNode }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }, key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('mousedown', away); addEventListener('keydown', key)
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', key) }
  }, [open])
  const r = 7, c = 2 * Math.PI * r
  return (
    <div className="limits" ref={box}>
      <button className={`ring ${level(used)}`} aria-expanded={open} aria-label={says} title={says} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 18 18" aria-hidden><circle cx="9" cy="9" r={r} /><circle cx="9" cy="9" r={r} strokeDasharray={`${(Math.min(100, used) / 100) * c} ${c}`} /></svg>
      </button>
      {open && (
        <section className="limits-card" role="dialog" aria-label={label}>
          <header><span>{title}</span>{onAll && <button className="link" onClick={() => { setOpen(false); onAll() }}>See all</button>}</header>
          {children}
        </section>
      )}
    </div>
  )
}

/** How much of its plan an agent has used: a ring with the fullest limit, and a card with each one. */
export function Limits({ limits, who, onAll }: { limits: Limit[]; who: string; onAll?(): void }) {
  if (!limits.length) return null
  const most = limits.reduce((a, b) => (b.used > a.used ? b : a)), says = `${Math.round(most.used)}% of the ${most.name.toLowerCase()} used`
  return <Ring used={most.used} says={`${who}'s plan: ${says}`} title={`Plan usage limits · ${who}`} label={`${who}'s plan limits`} onAll={onAll}><LimitList limits={limits} /></Ring>
}

/** How full this chat is, beside its plan. */
export function Context({ s, used, who, onAll, onMore }: { s: Session; used: Used | null; who: string; onAll?(): void; /** Asks the agent what fills it. */ onMore?(): void }) {
  const full = fullOf(s, used)
  if (full === null || !used) return null
  return <Ring used={full} says={`This chat's context: ${Math.round(full)}% full`} title={`Context · ${who}`} label="This chat's context" onAll={onAll}>
    <ContextFacts s={s} used={used} />
    {onMore && <button className="link" onClick={onMore}>See what fills it</button>}
  </Ring>
}
