import { useEffect, useState } from 'react'
import type { Tool } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Skeleton } from './Skeleton.tsx'
import { agentName } from './store.ts'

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
