import { PromptSavings, type InputReport } from './InputTrial.tsx'
import { useEffect, useState } from 'react'
import type { KnownPlan, Load, Used } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Skeleton } from './Skeleton.tsx'
import { agentName, isAgent, useStore } from './store.ts'
import { limitsNow, limitsOf, planOf, type Limit, type Plan } from './limits.ts'
import { ContextFacts, LimitList } from './Limits.tsx'
import { Switch } from './Settings.tsx'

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

/** The plan limits of a chat's account: what any chat heard last, or what this one says when nothing is shared. */
export function useLimits(s: Session, used: Used | null, plan: Plan): Limit[] {
  const { plans } = useStore(), known = planOf(plans, s)
  // Codex in its terminal says its limits only in its log, so they are passed on to the other chats from here
  useEffect(() => { if (s.agent === 'codex' && !s.engine && !s.remote && used?.limits.length && used.at > (known?.at ?? 0)) void bay.ask('heard-limits', { id: s.id, limits: used.limits, at: used.at }).catch(() => {}) }, [s.id, used?.at])
  return known ? limitsNow(known) : limitsOf(s.agent, s.limits ?? null, used?.limits ?? null, plan)
}

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }), date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const stamp = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? time : date).format(at)
function ago(at: number) {
  const m = Math.floor((Date.now() - at) / 60_000), h = Math.floor(m / 60)
  return h >= 48 ? `${Math.floor(h / 24)} days ago` : h ? `${h} h ${m % 60} min ago` : m ? `${m} min ago` : 'just now'
}
const tokens = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'token' : 'tokens'}`
const share = (part: number, all: number) => `${all ? Math.round((100 * part) / all) : 0}%`

type Change = { semantic?: boolean; inputMode?: boolean; adaptive?: boolean; agentTools?: boolean; direct?: boolean; live?: boolean; paused?: boolean }
type ShadowReport = {
  /** Turned on in Settings, under Beta program. */ beta?: boolean
  adaptive?: boolean; agentTools?: boolean; direct?: boolean; live?: boolean; paused: boolean; skipped: number; saveError: boolean
  input?: InputReport
  vocabulary?: { available: boolean; terms: number; hints: number; uses: number; cost: number; avoided: number; skipped: number; error: boolean }
  today: null | { term_deliveries?: number; group_letters?: number; group_tokens?: number; delivered: number; saved: number; learned: number; count: number; shorter: number; failures: number; original: number; proposed: number; micros: number }
}

/** What AAL knows, for those who turned it on in the beta program, and how to change it. */
function useShadow(s: Session, off: boolean) {
  const [revision, refresh] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { value } = useWatched<ShadowReport>(() => bay.ask('aal-shadow', { id: s.id }), `${s.id}:${revision}`, off)
  // the last answer stays while it is asked again, so the page does not jump after a switch
  const [last, setLast] = useState<ShadowReport | null>(null)
  useEffect(() => { if (value) setLast(value) }, [value])
  const change = async (c: Change) => {
    setBusy(true)
    try { await bay.ask('aal-shadow', { id: s.id, ...c }); setError(''); refresh((n) => n + 1) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  const data = off ? null : value ?? last
  return { data: data?.beta ? data : null, busy, error, change }
}

function AgentMessages({ s, data }: { s: Session; data: ShadowReport }) {
  const d = data.today, v = data.vocabulary, sending = !!data.live && !data.paused
  if (!d) return <section className="aal-messages"><h3>Agent messages today</h3><p>None yet for your {agentName(s)} chats.</p></section>
  // what was only measured, because sending shorter messages was off
  const missed = Math.max(0, d.original - d.proposed - d.saved), could = !d.saved && !sending && missed > 0, net = v ? v.avoided - v.cost : 0
  return <section className="aal-messages">
    <h3>Agent messages today</h3>
    <strong className={`big ${d.saved ? 'good' : ''}`}>{could ? `Could save ${tokens(missed)}` : d.saved ? `${tokens(d.saved)} saved` : 'Nothing saved yet'}</strong>
    <div>{could ? `Your agents’ messages used ${tokens(d.original)}. They could have used ${d.proposed.toLocaleString()}.` : d.saved ? `Your agents’ messages used ${tokens(d.original - d.saved)} instead of ${d.original.toLocaleString()}.` : `Your agents’ messages used ${tokens(d.original)}.`}</div>
    <p>{could ? `${share(d.shorter, d.count)} of them (${d.shorter} of ${d.count}) could be shorter.` : `shellBay shortened ${share(d.delivered, d.count)} of them (${d.delivered} of ${d.count}).`} Estimated, for all your {agentName(s)} chats since midnight UTC.</p>
    {!!d.failures && <p role="alert">{d.failures} {d.failures === 1 ? 'message' : 'messages'} could not be rebuilt exactly, so {d.failures === 1 ? 'it was' : 'they were'} sent in full.</p>}
    <details><summary>More about these messages</summary>
      {!could && missed > 0 && <div className="row"><span>Could have saved while sending was off</span><b>{tokens(missed)}</b></div>}
      <div className="row"><span>Used a shortcut</span><b>{d.term_deliveries ?? 0}</b></div>
      <div className="row"><span>Used shortened labels</span><b>{d.learned ?? 0}</b></div>
      {!!d.group_letters && <div className="row"><span>Average message to a group</span><b>{tokens(Math.round((d.group_tokens ?? 0) / d.group_letters))}</b></div>}
      <div className="row"><span>Time added per message</span><b>{(d.micros / d.count / 1000).toFixed(2)} ms</b></div>
      {data.adaptive && v && <>
        <div className="row"><span>Shortcuts learned in this folder</span><b>{v.terms}</b></div>
        <div className="row"><span>Shortcuts offered, then used</span><b>{v.hints}, then {v.uses}</b></div>
        <div className="row"><span>Shortcuts, net result</span><b>{net < 0 ? `${tokens(-net)} lost` : `${tokens(net)} saved`}</b></div>
      </>}
      <p>The effect on your plan is not known.{data.adaptive && ' Shortcuts are counted since shellBay’s background process started.'}</p>
    </details>
  </section>
}

function MessageSettings({ data, busy, error, change }: { data: ShadowReport; busy: boolean; error: string; change(c: Change): void }) {
  const v = data.vocabulary, i = data.input, off = busy || data.paused, idle = off || !data.live
  const line = (name: string, why: string, on: boolean, disabled: boolean, c: (on: boolean) => Change) => <label className="set"><b>{name}</b><p>{why}</p><Switch on={on} off={disabled} set={(x) => change(c(x))} /></label>
  return <section className="aal-shadow">
    <h3>Settings</h3>
    {data.live === undefined ? <p>Finish the update to change these.</p> : <>
      {line('Pause everything', 'Stops everything below, in all chats. Your choices are kept.', data.paused, busy, (paused) => ({ paused }))}
      <div className={data.paused ? 'paused' : undefined}>
        {line('Send shorter messages', 'Off: agents get the full message, and shellBay only measures what it could save.', !!data.live, off, (live) => ({ live }))}
        {data.direct !== undefined && line('Ask agents to be brief', 'For new agent sessions, in all projects.', !!data.direct, idle, (direct) => ({ direct }))}
        {v && line('Learn shortcuts', v.available ? 'Saves phrases your agents repeat on this PC, separately for each folder. Needs the two above.' : 'Needs the Empirical CLI with AAL, and Node.js. Restart shellBay’s background process after installing them.', !!data.adaptive, off || (!data.adaptive && (idle || !data.direct || !v.available)), (adaptive) => ({ adaptive }))}
        {v && data.adaptive && line('Give agents shortcut tools', 'For new chats. About 143 tokens if all three tools load.', !!data.agentTools, off || (!data.agentTools && (idle || !data.direct || !v.available)), (agentTools) => ({ agentTools }))}
        {i && line('Measure my prompts', 'This chat only. Turning it off clears the counts.', i.enabled, off, (inputMode) => ({ inputMode }))}
        {i?.enabled && line('Find similar prompts', i.ready ? 'This chat only. Keeps up to 32 short prompts in memory until you turn it off. Avoid secrets.' : 'Needs the Empirical CLI with MiniLM. Run “empirical aal setup” to check it.', !!i.semantic, off || (!i.semantic && !i.ready), (semantic) => ({ semantic }))}
      </div>
    </>}
    {v?.error && <p role="alert">Learning failed. Agents use full words until it works again.</p>}
    {!!v?.skipped && <p>{v.skipped} {v.skipped === 1 ? 'message was' : 'messages were'} not learned from.</p>}
    {!!data.skipped && <p>{data.skipped} {data.skipped === 1 ? 'message was' : 'messages were'} not counted since shellBay’s background process started.</p>}
    {(data.saveError || error) && <p role="alert">{error || 'Could not save the counts.'}</p>}
  </section>
}

function PlanCard({ name, at, limits }: { name: string; at?: number; limits: Limit[] }) {
  return <div className="card"><header><b>{name}</b>{!!at && <span>Updated {stamp(at)}</span>}</header><LimitList limits={limits} /></div>
}
const same = (p: KnownPlan, s: Session) => p.agent === s.agent && p.account === (s.account ?? null)

/** The plans of every agent account, what this chat has used, and what its programs use now. */
export function Usage({ session: s, busy }: { session: Session; busy: Busy | null }) {
  const agent = isAgent(s), { value: u, looked } = useWatched<Used | null>(() => bay.used(s.id), `${s.id} ${s.chatId}`, !agent)
  const { plans } = useStore(), known = planOf(plans, s), own = useLimits(s, u, null)
  const aal = useShadow(s, !agent || !!s.remote || s.agent === 'copilot'), d = aal.data
  // this chat's account first
  const all = [...plans].sort((a, b) => Number(same(b, s)) - Number(same(a, s)))
  return (
    <div className="scroll usage">
      {(agent || plans.length > 0) && <section className="plans">
        <h3>Your plans</h3>
        {!known && own.length > 0 && <PlanCard name={s.remote ? `${agentName(s)} on ${s.remote.host}` : agentName(s)} limits={own} />}
        {all.map((p) => <PlanCard key={`${p.agent} ${p.account}`} name={agentName(p)} at={p.at} limits={limitsNow(p)} />)}
        {!known && !own.length && agent && s.agent !== 'copilot' && <p>{s.agent === 'claude' ? 'Claude says its limits after its first answer.' : `${agentName(s)} has not said its limits yet.`}</p>}
        {plans.length > 0 && <p>The same in every chat and project. They change when any chat hears new numbers.</p>}
      </section>}
      {agent && <section>
        <h3>This chat</h3>
        {!looked ? <Skeleton label="Looking at what it used" rows={5} two={false} title={false} /> : s.agent === 'copilot' ? <p>Copilot does not write down what it uses until it ends. Its own footer shows it.</p> : !u ? <p>Nothing used yet</p> : <>
          <div className="card"><header><b>{agentName(s)}</b>{u.model && <span>{u.model}</span>}</header><ContextFacts s={s} used={u} /></div>
          <p>In tokens, from {agentName(s)}’s own log at {stamp(u.at)}.{u.part && ' This chat is very long, so its beginning is not counted.'}{!u.fits && !s.fits && s.agent === 'claude' && (s.engine ? ' How full it is shows after its next answer.' : ' Claude does not say here how much fits.')}</p>
        </>}
      </section>}
      {d && <AgentMessages s={s} data={d} />}
      {d?.input?.enabled && <PromptSavings id={s.id} input={d.input} paused={d.paused} />}
      <section>
        <h3>This session on this PC</h3>
        {s.endedAt !== null ? <p>{s.status === 'asleep' ? 'It is asleep. It starts again, with the programs it ran, when you open it.' : 'It is not running.'}</p> : !busy ? <Skeleton label="Looking at what it uses" rows={3} two={false} title={false} /> : <>
          <div className="trio"><div><strong>{busy.percent === null ? '…' : `${busy.percent.toFixed(1)}%`}</strong><span>processor</span></div><div><strong>{busy.memory}</strong><span>memory</span></div><div><strong>{busy.processes}</strong><span>{busy.processes === 1 ? 'program' : 'programs'}</span></div></div>
          <p>Only this session: its agent and the programs it started.</p>
        </>}
        <p>Started {ago(s.createdAt)}.{s.endedAt !== null && ` ${s.status === 'asleep' ? 'It fell asleep' : 'It ended'} ${ago(s.endedAt)}.`}</p>
      </section>
      {d && <MessageSettings data={d} busy={aal.busy} error={aal.error} change={aal.change} />}
    </div>
  )
}
