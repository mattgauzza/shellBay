import { useEffect, useState } from 'react'
import type { Addon, OwnTools, Tool } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Skeleton } from './Skeleton.tsx'
import { Switch } from './Settings.tsx'
import { agentName, useStore } from './store.ts'

/** What was found for each session, so going back to the tab does not check again. */
const seen = new Map<string, Tool[]>()
const STATE: Record<Tool['state'], string> = { on: 'Connected', 'sign-in': 'Needs sign-in', failed: 'Did not connect', off: 'Turned off', set: 'Set up' }

/** The tools (MCP servers) the agent of a session is connected to. */
export function Tools({ session: s }: { session: Session }) {
  const [list, setList] = useState<Tool[] | null>(seen.get(s.id) ?? null), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false)
  const look = () => {
    setBusy(true); setWrong('')
    void bay.tools(s.id).then((l) => { seen.set(s.id, l); setList(l) }, (e: Error) => setWrong(e.message)).finally(() => setBusy(false))
  }
  useEffect(() => { setList(seen.get(s.id) ?? null); if (!seen.has(s.id)) look() }, [s.id])
  const name = agentName(s), order: Tool['state'][] = ['failed', 'sign-in', 'on', 'set', 'off']
  const sorted = [...(list ?? [])].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.name.localeCompare(b.name))
  return (
    <div className="scroll connected-tools">
      <Own />
      <Addons />
      <section>
        <h3>Connected tools</h3>
        <p>What {name} lists for this folder.{s.agent === 'codex' ? ' Codex does not check that each one connects.' : ''} A session that started before a change keeps the tools it started with.</p>
        {wrong && <p role="alert">{wrong}</p>}
        {!list && !wrong ? <Skeleton label={`Asking ${name} for its tools`} rows={5} /> : list && !list.length ? <p>{name} has no tools connected here.</p> : (
          <ul>{sorted.map((t) => <li key={t.name} className={`tool ${t.state}`}><b>{t.name}</b><span className="state">{STATE[t.state]}</span><small title={t.to}>{t.to}</small>{t.note && t.note !== STATE[t.state] && t.state !== 'on' && <small>{t.note}</small>}</li>)}</ul>
        )}
        {(list || wrong) && <button disabled={busy} onClick={look}>{busy ? 'Checking' : 'Check again'}</button>}
        {sorted.some((t) => t.state === 'sign-in') && <p>To sign in to a tool, type /mcp in the chat.</p>}
      </section>
    </div>
  )
}

/** shellBay's sister apps: what each gives the agents, and a button that puts it into Claude Code and Codex. */
const ADDONS: Record<Addon['id'], { name: string; what: string; site: string }> = {
  empirical: { name: 'Empirical', what: 'Memory across chats. Your agents remember decisions, fixes and what you prefer, from one chat to the next, in Claude and Codex alike.', site: 'https://empirical.gauzza.com/' },
  gauzzadocs: { name: 'gauzzaDocs', what: 'Documents you work on together. Your agents write, edit and comment in a doc while you watch it change.', site: 'https://mattgauzza.github.io/gauzzaDocs/' },
}
const both = (a: Addon) => ['claude', 'codex'].every((x) => a.agents.includes(x))
let known: Addon[] | null = null

function Addons() {
  const [list, setList] = useState<Addon[] | null>(known), [busy, setBusy] = useState(''), [wrong, setWrong] = useState('')
  useEffect(() => { if (!known) void bay.addons().then((l) => { known = l; setList(l) }, () => setList([])) }, [])
  const add = (id: Addon['id']) => {
    setBusy(id); setWrong('')
    void bay.addonInstall(id).then((r) => { if ('error' in r) setWrong(r.error); else { known = r; setList(r) } }, (e: Error) => setWrong(e.message)).finally(() => setBusy(''))
  }
  if (!list?.length) return null
  return (
    <section className="addons">
      <h3>From the makers of shellBay</h3>
      <div className="addon-list">{list.map((a) => {
        const it = ADDONS[a.id]
        return (
          <div className="addon" key={a.id}>
            <b>{it.name}</b>
            <p>{it.what}</p>
            {!a.there ? <button onClick={() => bay.openLink(it.site)} title={`Open ${it.name}'s site`}>Get {it.name}</button>
              : both(a) ? <span className="state">In Claude and Codex. New chats have it.</span>
              : <button disabled={!!busy} onClick={() => add(a.id)} title="Install it into Claude Code and Codex">{busy === a.id ? 'Adding' : 'Add to Claude and Codex'}</button>}
          </div>
        )
      })}</div>
      {wrong && <p role="alert">{wrong}</p>}
    </section>
  )
}

/** shellBay's own tools, in groups that can each be turned off for chats started after. */
function Own() {
  const [list, setList] = useState<OwnTools[] | null>(null), [busy, setBusy] = useState(''), [wrong, setWrong] = useState('')
  // the Browser group is the Browser tab setting, which Settings can change too
  const { browserOn } = useStore()
  useEffect(() => { void bay.ownTools().then(setList, (e: Error) => setWrong(e.message)) }, [browserOn])
  const turn = (key: string, on: boolean) => {
    setBusy(key); setWrong('')
    void bay.ownToolSet(key, on).then((r) => { if ('error' in r) setWrong(r.error); else setList(r) }, (e: Error) => setWrong(e.message)).finally(() => setBusy(''))
  }
  if (!list) return wrong ? <p role="alert">{wrong}</p> : null
  return (
    <section className="own-tools">
      <h3>Built into shellBay</h3>
      <p>What shellBay gives every chat. A chat that started before a change keeps the tools it started with.</p>
      {wrong && <p role="alert">{wrong}</p>}
      <ul>{list.map((g) => (
        <li key={g.key} className={g.on ? 'on' : 'off'}>
          <b>{g.title}</b>
          <Switch on={busy === g.key ? null : g.on} set={(on) => turn(g.key, on)} label={g.on ? `Turn ${g.title} off` : `Turn ${g.title} on`} />
          <small title={g.tools.join(', ')}>{g.what}</small>
        </li>
      ))}</ul>
    </section>
  )
}
