import { useEffect, useState } from 'react'
import type { Load, Used } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Skeleton } from './Skeleton.tsx'
import { agentName, isAgent } from './store.ts'
import { limitsOf } from './limits.ts'

const EVERY_MS = 3000
/** Asks again every few seconds while the window is in view. A slow answer never piles up. */
function useWatched<T>(read: () => Promise<T>, key: string, off = false) {
  const [value, setValue] = useState<T | null>(null), [looked, setLooked] = useState(false)
  useEffect(() => {
    setValue(null); setLooked(false)
    if (off) return
    let gone = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') { const v = await read().catch(() => null); if (gone) return; setValue(() => v); setLooked(true) }
      timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { gone = true; clearTimeout(timer) }
  }, [key, off])
  return { value, looked }
}

export const size = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.round(n / 2 ** 20)} MB`)
/** Part of the whole processor that was used between two looks. */
export const percentOf = (cpu: number, ms: number, cores: number) => (ms > 0 ? Math.max(0, Math.min(100, (cpu / ms / cores) * 100)) : null)
export type Busy = { percent: number | null; memory: string; processes: number }
/** What a running session uses now. Processor use needs two looks, so it comes a little later. */
export function useLoad(s: Session | null): Busy | null {
  const off = !s || s.endedAt !== null || !!s.remote, { value } = useWatched(async () => {
    const at = performance.now(), l: Load | null = await bay.load(s!.id)
    return l && { ...l, at }
  }, s?.id ?? '', off)
  const [pair, setPair] = useState<[typeof value, typeof value]>([null, null])
  useEffect(() => setPair(([, b]) => [value && b, value]), [value])
  const [a, b] = pair
  if (off || !b) return null
  return { percent: a ? percentOf(b.cpu - a.cpu, b.at - a.at, b.cores) : null, memory: size(b.memory), processes: b.processes }
}
/** The model a chat uses and how full its context is. */
export const useUsed = (s: Session) => useWatched<Used | null>(() => bay.used(s.id), `${s.id} ${s.chatId}`).value
export const busyText = (b: Busy) => `${b.percent === null ? '' : `${b.percent < 10 ? b.percent.toFixed(1) : Math.round(b.percent)}% CPU, `}${b.memory}`

const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n))
const when = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }), time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }), date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const stamp = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? time : date).format(at)
const span = (minutes: number) => (minutes % 10080 === 0 ? (minutes === 10080 ? 'This week' : `${minutes / 10080} weeks`) : minutes % 1440 === 0 ? (minutes === 1440 ? 'Today' : `${minutes / 1440} days`) : `${Math.round(minutes / 60)} hours`)
function ago(at: number) {
  const m = Math.floor((Date.now() - at) / 60_000), h = Math.floor(m / 60)
  return h >= 48 ? `${Math.floor(h / 24)} days ago` : h ? `${h} h ${m % 60} min ago` : m ? `${m} min ago` : 'just now'
}
const Bar = ({ part, label }: { part: number; label: string }) => <meter min={0} max={100} high={85} value={part} aria-label={label} />

/** What a chat has used, and what its programs use now. */
export function Usage({ session: s, busy }: { session: Session; busy: Busy | null }) {
  const agent = isAgent(s), { value: u, looked } = useWatched<Used | null>(() => bay.used(s.id), `${s.id} ${s.chatId}`, !agent)
  const full = u?.fits && u.context !== null ? Math.round((u.context / u.fits) * 100) : null
  return (
    <div className="scroll usage">
      {agent && <section>
        <h3>This chat</h3>
        {!looked ? <Skeleton label="Looking at what it used" rows={5} two={false} title={false} /> : s.agent === 'copilot' ? <p>Copilot does not write down what it uses until it ends. Its own footer shows it.</p> : !u ? <p>Nothing used yet</p> : <>
          {u.context !== null && <div className="row"><span>In its context</span><b>{count(u.context)}{u.fits ? ` of ${count(u.fits)}` : ''}</b></div>}
          {full !== null && <Bar part={full} label={`Context ${full}% full`} />}
          <div className="row"><span>Sent</span><b>{count(u.sent)}</b></div>
          <div className="row"><span>Sent again from its cache</span><b>{count(u.again)}</b></div>
          <div className="row"><span>Written</span><b>{count(u.written)}</b></div>
          {u.model && <div className="row"><span>Model</span><b>{u.model}</b></div>}
          <p>In tokens, from {agentName(s)}’s own log at {stamp(u.at)}.{u.part && ' This chat is very long, so its beginning is not counted.'}{!u.fits && s.agent === 'claude' && ' Claude does not write down how much fits.'}</p>
        </>}
      </section>}
      {agent && s.agent !== 'copilot' && u && <section>
        <h3>Your plan</h3>
        {limitsOf(s.agent, s.limits ?? null, u.limits, null).map((l) => <div key={l.name}><div className="row"><span>{l.name}</span><b>{Math.round(l.used)}% used</b></div><Bar part={l.used} label={`${l.name}: ${Math.round(l.used)}% used`} />{l.resets && <p>Starts over {when.format(l.resets)}</p>}</div>)}
        {!limitsOf(s.agent, s.limits ?? null, u.limits, null).length && <p>{s.agent === 'claude' ? 'Claude says this after its first answer. Type /usage in the chat to see it now.' : 'Codex has not said yet.'}</p>}
      </section>}
      <section>
        <h3>This session on this PC</h3>
        {s.endedAt !== null ? <p>{s.status === 'asleep' ? 'It is asleep. It starts again, with the programs it ran, when you open it.' : 'It is not running.'}</p> : !busy ? <Skeleton label="Looking at what it uses" rows={3} two={false} title={false} /> : <>
          <div className="row"><span>Processor</span><b>{busy.percent === null ? 'Looking' : `${busy.percent.toFixed(1)}%`}</b></div>
          <div className="row"><span>Memory</span><b>{busy.memory}</b></div>
          <div className="row"><span>Programs</span><b>{busy.processes}</b></div>
          <p>Only this session: its agent and the programs it started. Other sessions are not counted.</p>
        </>}
        <div className="row"><span>Started</span><b>{ago(s.createdAt)}</b></div>
        {s.endedAt !== null && <div className="row"><span>{s.status === 'asleep' ? 'Asleep since' : 'Ended'}</span><b>{ago(s.endedAt)}</b></div>}
      </section>
    </div>
  )
}
