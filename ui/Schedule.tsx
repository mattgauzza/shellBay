import { useEffect, useState } from 'react'
import { LaunchChoice, type Tile } from './Launch.tsx'
import type { OtherTask, Project, Scheduled, Task } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { ProjectPicker } from './ProjectPicker.tsx'
import { Menu } from './Menu.tsx'
import { by } from './colors.ts'

const KINDS: Record<string, string> = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' }, OTHER = 'Other command'
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], ALL = [0, 1, 2, 3, 4, 5, 6], WEEK = [1, 2, 3, 4, 5]
const EVERY_MS = 10_000
const two = (n: number) => String(n).padStart(2, '0')
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
const clock = (time: string) => new Date(`2000-01-01T${time}:00`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const same = (a: number[], b: number[]) => a.length === b.length && b.every((d) => a.includes(d))
/** A moment, as someone would say it. */
function moment(at: string | number) {
  const d = new Date(at), days = Math.round((new Date(dayOf(d) + 'T00:00').getTime() - new Date(dayOf(new Date()) + 'T00:00').getTime()) / 86_400_000), time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return `${days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : d.toLocaleDateString([], days > 0 && days < 7 ? { weekday: 'long' } : { month: 'short', day: 'numeric' })} at ${time}`
}
function when(t: Task) {
  if (t.every === 'hour') return `Every hour from ${clock(t.time)}`
  if (t.every === 'once') return `Once, ${moment(`${t.from}T${t.time}`)}`
  const days = same(t.days, ALL) ? 'Every day' : same(t.days, WEEK) ? 'Weekdays' : t.days.length === 1 ? `Every ${DAYS[t.days[0]]}` : [...t.days].sort().map((d) => DAYS[d].slice(0, 3)).join(', ')
  return `${days} at ${clock(t.time)}`
}
const kindOf = (command: string) => { const n = command.trim().split(/\s/)[0].toLowerCase(); return KINDS[n] ? n : '' }
const last = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder

/** Adds or changes a task. */
function Edit({ first, known, onSaved, onClose }: { first: Task; known: Project[]; onSaved(): void; onClose(): void }) {
  const [t, setT] = useState(first), [kind, setKind] = useState(first.command ? kindOf(first.command) : 'claude'), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [repeat, setRepeat] = useState(first.every !== 'days' ? first.every : same(first.days, ALL) ? 'daily' : same(first.days, WEEK) ? 'week' : 'days')
  const [accounts, setAccounts] = useState<string[]>([]), [emails, setEmails] = useState<Record<string, string>>({})
  useEffect(() => { void bay.accounts().then(setAccounts, () => {}); void bay.signedIn().then(setEmails, () => {}) }, [])
  const set = (x: Partial<Task>) => { setT((was) => ({ ...was, ...x })); setError('') }
  const save = async () => {
    const every = repeat === 'once' || repeat === 'hour' ? repeat : 'days', now = new Date()
    let { from } = t
    // the first time is the next one, or Windows would make up for one that is over
    if (every !== 'once') from = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + (t.time <= `${two(now.getHours())}:${two(now.getMinutes())}` ? 1 : 0)))
    else if (new Date(`${from}T${t.time}`).getTime() <= Date.now()) return setError('That time has passed')
    setBusy(true)
    try {
      await bay.saveTask({ ...t, title: t.title.trim() || (kind ? t.prompt : t.command).trim().slice(0, 60), every, days: repeat === 'daily' ? ALL : repeat === 'week' ? WEEK : t.days, from, account: kind === 'claude' ? t.account : null, prompt: kind ? t.prompt : '', command: t.command || kind })
      onSaved()
    } catch (e: any) { setError(e.message); setBusy(false) }
  }
  return (
    <Dialog label={first.title ? 'Change the task' : 'New task'} onClose={onClose}>
      <form className="tasks" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <h2>{first.title ? 'Change the task' : 'New task'}</h2>
        <LaunchChoice label="What to run" chosen={kind || 'other'} onChoose={(x) => { const k = x.key === 'other' ? '' : x.key; setKind(k); set({ command: k }) }} tiles={[
          ...Object.entries(KINDS).map(([k, name]): Tile => ({ key: k, name, sub: k, agent: k })),
          { key: 'other', name: OTHER, sub: 'Any command you type', plain: true }
        ]} />
        {kind ? <label className="field">What it should do<textarea data-first value={t.prompt} maxLength={6000} placeholder="Run the tests and fix what fails" onChange={(e) => set({ prompt: e.target.value })} /></label>
          : <label className="field">Command<input data-first value={t.command} spellCheck={false} placeholder="npm run report" onChange={(e) => set({ command: e.target.value })} /></label>}
        <label className="field">Name<input value={t.title} maxLength={80} placeholder={(kind ? t.prompt : t.command).trim().slice(0, 60) || 'Nightly tests'} onChange={(e) => set({ title: e.target.value })} /></label>
        <ProjectPicker folder={t.cwd} known={known} onChange={(cwd) => set({ cwd })} />
        {kind === 'claude' && accounts.length > 0 && (
          <label className="field">Claude account
            <select value={t.account ?? ''} onChange={(e) => set({ account: e.target.value || null })}><option value="">{emails[''] ? `${emails['']} (default)` : 'Default account'}</option>{accounts.map((a) => <option key={a} value={a}>{emails[a] ? `${emails[a]} (${a})` : a}</option>)}</select>
          </label>
        )}
        <div className="times">
          <label className="field">Repeat<select value={repeat} onChange={(e) => { setRepeat(e.target.value); setError('') }}><option value="daily">Every day</option><option value="week">Weekdays</option><option value="days">Chosen days</option><option value="hour">Every hour</option><option value="once">Once</option></select></label>
          <label className="field">{repeat === 'hour' ? 'Starting at' : 'Time'}<input type="time" required value={t.time} onChange={(e) => set({ time: e.target.value })} /></label>
        </div>
        {repeat === 'days' && <div className="weekdays" role="group" aria-label="Days">{DAYS.map((d, i) => <label key={d} title={d}><input type="checkbox" aria-label={d} checked={t.days.includes(i)} onChange={(e) => set({ days: e.target.checked ? [...t.days, i] : t.days.filter((x) => x !== i) })} /><span>{d.slice(0, 2)}</span></label>)}</div>}
        {repeat === 'once' && <label className="field">Day<input type="date" required value={t.from} min={dayOf(new Date())} onChange={(e) => set({ from: e.target.value })} /></label>}
        <label className="check"><input type="checkbox" checked={t.wake} onChange={(e) => set({ wake: e.target.checked })} />Wake this PC from sleep for it</label>
        {kind && <p className="note">If it asks for permission, it waits until you answer.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button type="button" onClick={onClose}>Cancel</button><button className="main" disabled={busy}>{first.title ? 'Save' : 'Add'}</button></div>
      </form>
    </Dialog>
  )
}

/** When it runs next, as two short lines. */
function nextOf(at: string | number | null, on: boolean | null, what = '') {
  if (on === false) return ['Off', 'turned off']
  if (on === null) return ['Missing', 'from Windows']
  if (!at) return /sign in|log ?on/i.test(what) ? ['At sign-in', ''] : /start/i.test(what) ? ['At startup', ''] : /^once/i.test(what) ? ['Done', 'ran once'] : ['Not planned', '']
  const [day, time] = moment(at).split(' at ')
  return [day[0].toUpperCase() + day.slice(1), time]
}
/** What an exit code means, when Windows says. */
function ended(code: number) {
  const hex = code < 0 ? `0x${(code >>> 0).toString(16)}` : String(code)
  const known: Record<string, string> = { '0xc000013a': 'it was closed before it finished', '0x8004131f': 'it was still running from last time', '0x80070002': 'its program wasn’t found', '0x1': 'it stopped with an error', '1': 'it stopped with an error' }
  return `${known[hex] ? `${known[hex][0].toUpperCase()}${known[hex].slice(1)}` : 'It failed'} (code ${hex})`
}
type Item = [string, () => void]

/** One task: when it runs next, what it is, how its last run went, and what can be done with it. */
function Row({ name, agent, what, next, on, last, bad, busy, items, onRun, onTurn, why, children }: { name: string; agent?: string; what: string; next: string[]; on: boolean | null; last: React.ReactNode; bad?: boolean; busy?: boolean; items: Item[]; onRun?(): void; onTurn?(): void; why?: string; children?: React.ReactNode }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  return (
    <div className={`task ${on ? '' : 'off'}`}>
      <p className="next"><b>{next[0]}</b><span>{next[1]}</span></p>
      <div className="about">
        <b>{name}</b>
        <span>{agent && <i className={by(agent)}>{KINDS[agent]}</i>}{what}</span>
        {why && <span className="why">{why}</span>}
        <span className={`last ${bad ? 'bad' : ''}`}>{busy && <i className="dot" />}{last}</span>
      </div>
      {children}
      {onRun && <button onClick={onRun} disabled={!on || busy}>{busy ? 'Running' : 'Run now'}</button>}
      {onTurn && <input type="checkbox" role="switch" checked={!!on} aria-label={on ? `Turn ${name} off` : `Turn ${name} on`} title={on ? 'On. Click to turn it off' : 'Off. Click to turn it on'} onChange={onTurn} />}
      {items.length > 0 ? <button className="more" aria-label={`More for ${name}`} title="More" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 190, y: r.bottom + 4 }) }}>⋯</button> : <span className="more" />}
      {menu && <Menu name={name} x={menu.x} y={menu.y} onClose={() => setMenu(null)}>{items.map(([n, go]) => <button key={n} role="menuitem" onClick={() => { setMenu(null); go() }}>{n}</button>)}</Menu>}
    </div>
  )
}

type Props = { hidden: boolean; folder: string; known: Project[]; /** Shows the session of a run. False when it is gone. */ onSession(id: string): boolean; onError(text: string): void }
/** What runs at set times: the person's own tasks, and scripts that are in Windows' schedule already. */
export function Schedule({ hidden, folder, known, onSession, onError }: Props) {
  const [all, setAll] = useState<{ own: Scheduled[]; others: OtherTask[] } | null>(null), [editing, setEditing] = useState<Task | null>(null), [error, setError] = useState(''), [sure, setSure] = useState<string | null>(null)
  const load = () => bay.schedule().then((a) => { setAll(a); setError('') }, (e) => setError(e.message))
  useEffect(() => { if (hidden) return; void load(); const t = setInterval(() => { if (document.visibilityState === 'visible') void load() }, EVERY_MS); return () => clearInterval(t) }, [hidden])
  const go = (p: Promise<void>, soon = false) => void p.then(() => { void load(); if (soon) setTimeout(() => void load(), 2500) }, (e) => onError(e.message))
  const add = () => setEditing({ id: crypto.randomUUID(), title: '', command: 'claude', account: null, cwd: folder, prompt: '', every: 'days', days: ALL, from: dayOf(new Date()), time: '09:00', wake: false })
  return (
    <div className="page tasks" hidden={hidden}>
      <header className="top">
        <div><h1>Schedule</h1><p>Agents and commands that run at set times, even when shellBay is closed.</p></div>
        <button className="main" onClick={add}>New task</button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      <section>
        <header><h2>Your tasks</h2></header>
        {all?.own.map((t) => { const run = t.runs.at(-1), agent = kindOf(t.command); return (
          <Row key={t.id} name={t.title} agent={agent || undefined} what={`${agent ? '' : `${t.command} `}in ${last(t.cwd)}. ${when(t)}`} next={nextOf(t.next, t.on, t.every === 'once' ? 'once' : '')} on={t.on}
            why={t.on === null ? 'It isn’t in Windows’ schedule anymore. Choose Change and save it to put it back.' : undefined}
            bad={!!run?.note} last={!run ? 'Hasn’t run yet' : run.note ? `Didn’t run ${moment(run.at)}. ${run.note}` : <>Ran {moment(run.at)}. <button className="link" onClick={() => { if (!onSession(run.session!)) onError('That session is no longer kept') }}>Show it</button></>}
            items={[['Change', () => setEditing(t)], ['Remove', () => setSure(t.id)]]}
            onRun={t.on !== null ? () => go(bay.runTask(t.id), true) : undefined} onTurn={t.on !== null ? () => go(bay.turnTask(t.id, !t.on)) : undefined}>
            {sure === t.id && <span className="sure">Remove it? <button onClick={() => setSure(null)}>Keep it</button><button className="main" onClick={() => { setSure(null); go(bay.dropTask(t.id)) }}>Remove it</button></span>}
          </Row>
        ) })}
        {all && !all.own.length && <div className="empty"><b>Nothing is scheduled yet</b><p>Each run opens as a session in its project and takes the place of the last one. Tasks run while you’re signed in to Windows, even when shellBay is closed. One that was missed runs as soon as it can.</p><button onClick={add}>Schedule a task</button></div>}
        {!!all?.own.length && <p className="soft">Each run opens as a session in its project and takes the place of the last one. One that was missed runs as soon as it can.</p>}
      </section>
      {!!all?.others.length && (
        <section>
          <header><h2>Other scripts Windows runs</h2></header>
          {all.others.map((t) => (
            <Row key={t.path} name={t.name} agent={t.agent || undefined} what={`${t.when}${t.time ? ` at ${clock(t.time)}` : ''}`} next={nextOf(t.next, t.on, t.when)} on={t.on} busy={t.busy}
              bad={!t.busy && !!t.code} last={t.busy ? 'Running now' : t.last ? (t.code ? `Last run ${moment(t.last)}. ${ended(t.code)}` : `Ran ${moment(t.last)}`) : 'Hasn’t run yet'}
              items={t.folder ? [['Open its folder', () => void bay.openFolder(t.folder)]] : []}
              onRun={() => go(bay.runTask(t.path), true)} onTurn={() => go(bay.turnTask(t.path, !t.on))} />
          ))}
        </section>
      )}
      {editing && <Edit first={editing} known={known} onSaved={() => { setEditing(null); void load() }} onClose={() => setEditing(null)} />}
    </div>
  )
}
