import { useEffect, useState } from 'react'
import type { Worked as Found } from '../shared/bridge.ts'
import { by as tint } from './colors.ts'
import { agentName } from './store.ts'

const DAYS = 7, SOON_MS = 2000, LATER_MS = 60_000, BY = 'worked by'
type Day = { date: Date; ms: number; tokens: number; again: number }

const time = (ms: number) => { const m = Math.round(ms / 60_000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m < 600 && m % 60 ? ` ${m % 60} min` : ''}` }
const short = (n: number) => n.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const dayOf = (t: number) => new Date(t).toDateString()

/** The last days of one agent, the oldest first, in this PC's own time. */
function daysOf(hours: Found['who'][number]['hours']): Day[] {
  const days = Array.from({ length: DAYS }, (_, i) => { const date = new Date(); date.setHours(12, 0, 0, 0); date.setDate(date.getDate() - (DAYS - 1 - i)); return { date, ms: 0, tokens: 0, again: 0 } })
  for (const [at, ms, sent, again, written] of hours) {
    const d = days.find((d) => d.date.toDateString() === dayOf(at))
    if (d) { d.ms += ms; d.tokens += sent + written; d.again += again }
  }
  return days
}

/** How long each agent worked today and in the last week, or how many tokens it used. "Busy" is how many of its chats work right now. */
export function Worked({ hidden, busy }: { hidden: boolean; busy(agent: string, account: string): number }) {
  const [found, setFound] = useState<Found | null>(null), [by, setBy] = useState(() => (localStorage.getItem(BY) === 'tokens' ? 'tokens' : 'time')), [at, setAt] = useState<string | null>(null)
  useEffect(() => {
    if (hidden) return
    let timer: ReturnType<typeof setTimeout>, over = false
    const look = () => void bay.worked().then((f) => { if (!over) { setFound(f); timer = setTimeout(look, f.ready ? LATER_MS : SOON_MS) } }, () => {})
    look()
    return () => { over = true; clearTimeout(timer) }
  }, [hidden])
  const value = (d: Day) => (by === 'time' ? d.ms : d.tokens), say = by === 'time' ? time : short
  const rows = (found?.who ?? []).map((w) => ({ ...w, key: `${w.agent} ${w.account}`, name: agentName(w), days: daysOf(w.hours) })).map((w) => ({ ...w, week: w.days.reduce((n, d) => n + value(d), 0) })).filter((w) => w.week > (by === 'time' ? 60_000 : 0)).sort((a, b) => b.week - a.week)
  if (!found?.who.length) return null
  // one scale for all, so the bars of two agents can be compared
  const most = Math.max(1, ...rows.flatMap((w) => w.days.map(value)))
  return (
    <section className="worked">
      <header>
        <h2>Agent activity{!found.ready && <em>Still counting</em>}</h2>
        <div className="kinds" role="radiogroup" aria-label="What to show">
          {(['time', 'tokens'] as const).map((k) => <label key={k}><input type="radio" name="worked" checked={by === k} onChange={() => { setBy(k); localStorage.setItem(BY, k) }} /><span>{k === 'time' ? 'Time' : 'Tokens'}</span></label>)}
        </div>
      </header>
      <div className="cards">
        {rows.map((w) => {
          const working = busy(w.agent, w.account), shown = w.days.find((d) => at === `${w.key} ${d.date.getTime()}`)
          return (
            <div key={w.key} className={`card ${tint(w.agent) ?? ''}`} onMouseLeave={() => setAt(null)}>
              <h3>{w.name}{working > 0 && <em><i className="dot working" />{working} working</em>}</h3>
              <div className="sums"><p><b>{say(value(w.days.at(-1)!))}</b> today</p><p><b>{say(w.week)}</b> in 7 days</p></div>
              <div className="bars">
                {w.days.map((d, i) => {
                  const key = `${w.key} ${d.date.getTime()}`, name = i === DAYS - 1 ? 'Today' : d.date.toLocaleDateString(undefined, { weekday: 'long' })
                  return (
                    <button key={key} type="button" aria-label={`${name}: ${time(d.ms)}, ${short(d.tokens)} tokens`} onMouseEnter={() => setAt(key)} onFocus={() => setAt(key)} onBlur={() => setAt(null)}>
                      <span><i className={i === DAYS - 1 ? 'now' : ''} style={{ height: value(d) ? `max(3px, ${(value(d) / most) * 100}%)` : 0 }} /></span>
                      <small>{d.date.toLocaleDateString(undefined, { weekday: 'narrow' })}</small>
                    </button>
                  )
                })}
                {shown && <div className="tip" role="tooltip"><b>{shown.date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</b><span>{time(shown.ms)} worked</span>{shown.tokens > 0 && <span>{short(shown.tokens)} tokens, and {short(shown.again)} from the cache</span>}</div>}
              </div>
            </div>
          )
        })}
      </div>
      <p className="note">Chats that work at the same time are added up, in shellBay and in other terminals.{by === 'tokens' && ' Copilot does not write down its tokens.'}</p>
    </section>
  )
}
