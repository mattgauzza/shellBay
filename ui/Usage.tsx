import { useEffect, useState } from 'react'
import type { Load, Used } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Skeleton } from './Skeleton.tsx'
import { agentName, isAgent } from './store.ts'
import { limitName, limitsOf } from './limits.ts'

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

type ShadowReport = {
  adaptive?: boolean; direct?: boolean; live?: boolean; paused: boolean; skipped: number; saveError: boolean
  vocabulary?: { available: boolean; terms: number; hints: number; uses: number; cost: number; avoided: number; skipped: number; error: boolean }
  today: null | { term_deliveries?: number; group_letters?: number; group_tokens?: number; delivered: number; saved: number; learned: number; count: number; shorter: number; failures: number; original: number; proposed: number; micros: number }
  windows: { name: string; reset: number; start: number; end: number; first: number; last: number; samples: number }[]
}

function ShadowUsage({ session }: { session: Session }) {
  const [revision, refresh] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { value: data, looked } = useWatched<ShadowReport>(() => bay.ask('aal-shadow', { id: session.id }), session.id + ':' + revision)
  if (!data) return looked ? <section><h3>AAL shadow mode</h3><p>Tracking unavailable. The session keeper may need an update.</p></section> : null
  const d = data.today, vocab = data.vocabulary
  const toggle = async (change: { adaptive?: boolean; direct?: boolean; live?: boolean; paused?: boolean }) => {
    setBusy(true)
    try { await bay.ask('aal-shadow', { id: session.id, ...change }); setError(''); refresh(n => n + 1) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  return <section className="aal-shadow">
    <div className="row"><h3>Adaptive Agent Language</h3><b>{data.paused ? 'Paused' : data.live ? 'Live' : 'Shadow'}</b></div>
    {data.live === undefined ? <p>Finish the update to enable live AAL.</p> : <div className="row">
      <button className="link" disabled={busy || data.paused} onClick={() => toggle({ live: !data.live })}>{data.live ? 'Use shadow mode' : 'Enable live AAL'}</button>
      <button className="link" disabled={busy} onClick={() => toggle({ paused: !data.paused })}>{data.paused ? 'Resume tracking' : 'Pause tracking'}</button>
    </div>}
    <p>{data.paused ? 'Tracking and compression paused for all chats.' : data.live ? 'Learns repeated agent message formats locally. Sends shorter versions only after an exact reconstruction check.' : 'Agents get original messages. No extra AI calls.'}</p>
    {data.direct !== undefined && <>
      <label><input type="checkbox" checked={data.direct} disabled={busy || !data.live || data.paused}
        onChange={e => toggle({ direct: e.target.checked })} /> Ask agents to write concise handoffs (experimental)</label>
      <p>Applies to new agent sessions in live mode across all projects. Running agents may retain earlier instructions. Check critical details. The account totals below cover delivery compression only.</p>
    </>}
    {vocab && <>
      <h4>Empirical vocabulary</h4>
      <label><input type="checkbox" checked={!!data.adaptive} disabled={busy || (!data.adaptive && (!data.live || data.paused || !data.direct || !vocab.available))}
        onChange={e => toggle({ adaptive: e.target.checked })} /> Learn shortcuts from agent messages</label>
      <p>Applies to all local chats in live mode with concise handoffs enabled. Stores repeated phrases on this computer, separately for each working folder. Agents see a shortcut when they use its phrase.</p>
      {!vocab.available && <p>Requires the Empirical CLI with AAL and Node.js. Restart the session keeper after installing.</p>}
      {vocab.error && <p>Learning failed. Use full words until the next successful update.</p>}
      {!!vocab.skipped && <p>{vocab.skipped} learning updates skipped across all folders.</p>}
      {data.adaptive && <>
        <div className="row"><span>Terms loaded for this folder</span><b>{vocab.terms}</b></div>
        <div className="row"><span>Hints offered / shortcuts used</span><b>{vocab.hints} / {vocab.uses}</b></div>
        <div className="row"><span>Estimated sender tokens saved after hints</span><b>{vocab.avoided - vocab.cost}</b></div>
        <p>Since the keeper started, shortcuts replaced an estimated {vocab.avoided} tokens and hints cost {vocab.cost}. Negative totals mean the hints cost more than they saved.</p>
      </>}
    </>}
    <h4>{agentName(session)} account today (UTC)</h4>
    {d ? <>
      {!!d.group_letters && <div className="row"><span>Average group message body</span><b>{Math.round((d.group_tokens ?? 0) / d.group_letters)} estimated tokens across {d.group_letters} deliveries</b></div>}
      <div className="row"><span>Sent shorter</span><b>{d.delivered ?? 0} of {d.count} deliveries</b></div>
      <div className="row"><span>With a vocabulary key</span><b>{d.term_deliveries ?? 0}</b></div>
      <div className="row"><span>With learned field labels</span><b>{d.learned ?? 0}</b></div>
      <div className="row"><span>Estimated tokens avoided</span><b>{(d.saved ?? 0).toLocaleString()}</b></div>
      <div className="row"><span>Shorter candidates</span><b>{d.shorter} of {d.count} deliveries</b></div>
      <div className="row"><span>Original tokens</span><b>{d.original.toLocaleString()}</b></div>
      <div className="row"><span>Estimated tokens with AAL</span><b>{d.proposed.toLocaleString()}</b></div>
      <div className="row"><span>Potential reduction</span><b>{d.original ? (100 * (1 - d.proposed / d.original)).toFixed(1) : 0}%</b></div>
      <div className="row"><span>Reconstruction failures</span><b>{d.failures}</b></div>
      <div className="row"><span>Background work per delivery</span><b>{(d.micros / d.count / 1000).toFixed(2)} ms</b></div>
      <p>Estimates use o200k_base for both agents. Potential reduction includes shadow comparisons. Subscription savings are unknown.</p>
    </> : <p>No incoming agent messages measured today.</p>}
    <h4>Plan usage observed</h4>
    {data.windows.map(w => <div key={w.name + w.reset}>
      <div className="row"><span>{limitName(w.name)}</span><b>{w.samples > 1 && <>{w.first}% to </>}{w.last}%</b></div>
      <p>Since {stamp(w.start)}. Resets {stamp(w.reset)}.</p>
    </div>)}
    <p>{data.windows.length ? 'Plan usage can include activity outside shellBay.' : 'Waiting for the provider to report usage and a reset time.'} Local tracking keeps up to 30 days of counts and plan readings.</p>
    {!!data.skipped && <p>Skipped {data.skipped} observations since startup.</p>}
    {(data.saveError || error) && <p role="alert">{error || 'Could not save the tracking history.'}</p>}
  </section>
}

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
      {agent && !s.remote && s.agent !== 'copilot' && <ShadowUsage key={s.id} session={s} />}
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
