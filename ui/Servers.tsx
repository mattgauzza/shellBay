import { useState } from 'react'
import type { Tunnel } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { useKept } from './useKept.ts'

type Props = {
  hidden: boolean
  tunnels: Tunnel[]
  /** Servers that sessions were started on, which need not be in the settings. */
  used: string[]
  onNew(server: string): void
  onPick(id: string): void
  onError(text: string): void
}
const STATE: Record<Tunnel['state'], string> = { off: 'Off', connecting: 'Connecting', on: 'On', waiting: 'Trying again soon', 'sign-in': 'Needs sign-in', changed: 'Stopped', failed: 'Stopped' }
const DOT: Record<Tunnel['state'], string> = { off: 'ended', connecting: 'working', on: 'done', waiting: 'quiet', 'sign-in': 'needs-you', changed: 'needs-you', failed: 'needs-you' }
const EMPTY = { id: '', host: '', port: 0, to: '', auto: true }

/** Adds or changes a port forward. */
function Forward({ first, hosts, onClose }: { first: Omit<Tunnel, 'state' | 'note'>; hosts: string[]; onClose(): void }) {
  const [t, setT] = useState({ ...first, port: first.port ? String(first.port) : '' }), [error, setError] = useState('')
  const set = (x: Partial<typeof t>) => { setT({ ...t, ...x }); setError('') }
  const save = async () => { try { await bay.ask('save-tunnel', { ...t, port: Number(t.port) || Number(/(\d+)$/.exec(t.to)?.[1]) || 0 }); onClose() } catch (e: any) { setError(e.message) } }
  return (
    <Dialog label="Port forward" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save() }}>
        <h2>{first.id ? 'Change the port forward' : 'Add a port forward'}</h2>
        <p>Makes a port on the server available on this PC only.</p>
        <label className="field">Server<input list="hosts" value={t.host} spellCheck={false} autoFocus={!first.host} placeholder="name@address" onChange={(e) => set({ host: e.target.value })} /></label>
        <datalist id="hosts">{hosts.map((h) => <option key={h} value={h} />)}</datalist>
        <label className="field">Port on the server<input value={t.to} spellCheck={false} autoFocus={!!first.host} placeholder="5432 or db.local:5432" onChange={(e) => set({ to: e.target.value })} /></label>
        <label className="field">Port on this PC<input value={t.port} inputMode="numeric" placeholder={/(\d+)$/.exec(t.to)?.[1] ?? 'The same'} onChange={(e) => set({ port: e.target.value.replace(/\D/g, '') })} /></label>
        <label className="check"><input type="checkbox" checked={t.auto} onChange={(e) => set({ auto: e.target.checked })} /><b>Connect when shellBay starts</b></label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button type="button" onClick={onClose}>Cancel</button><button className="main">{first.id ? 'Save' : 'Add'}</button></div>
      </form>
    </Dialog>
  )
}

/** Servers from the person's SSH settings, with sessions and port forwards on them. */
export function Servers({ hidden, tunnels, used, onNew, onPick, onError }: Props) {
  const { value: known, error } = useKept<string[]>(() => bay.servers(), 0), [editing, setEditing] = useState<typeof EMPTY | null>(null)
  const hosts = [...new Set([...(known ?? []), ...used, ...tunnels.map((t) => t.host)])]
  const go = (t: Parameters<typeof bay.ask>[0], o: object) => bay.ask(t, o).catch((e) => onError(e.message))
  const act = (t: Tunnel) => {
    if (t.state === 'sign-in') return <button className="main" onClick={() => void go('tunnel-sign-in', { id: t.id }).then((s) => s && onPick(s.id))}>Sign in</button>
    const on = t.state === 'on' || t.state === 'connecting' || t.state === 'waiting'
    return <button onClick={() => void go('tunnel', { id: t.id, on: !on })}>{on ? 'Disconnect' : 'Connect'}</button>
  }
  return (
    <div className="page servers" hidden={hidden}>
      {error && <p className="error" role="alert">{error}</p>}
      {hosts.map((h) => (
        <section key={h}>
          <header><h2>{h}</h2><button onClick={() => setEditing({ ...EMPTY, host: h })}>Add a port forward</button><button className="main" onClick={() => onNew(h)}>New session</button></header>
          {tunnels.filter((t) => t.host === h).map((t) => (
            <div key={t.id} className="row">
              <i className={`dot ${DOT[t.state]}`} />
              <div>
                <b>{t.state === 'on' ? <button className="link" title="Open in the browser" onClick={() => bay.openLink(`http://localhost:${t.port}`)}>localhost:{t.port}</button> : `localhost:${t.port}`}</b>
                <span>to {t.to}{t.auto && ', connects at the start'}</span>
                {t.note && <span className="why">{t.note}</span>}
                {t.state === 'changed' && <span className="why">Check with whoever runs it. If the change is expected, run <code>ssh-keygen -R {h.split('@').at(-1)}</code> and connect again.</span>}
              </div>
              <em className={DOT[t.state]}>{STATE[t.state]}</em>
              {act(t)}
              <button onClick={() => setEditing(t)}>Change</button>
              <button onClick={() => void go('drop-tunnel', { id: t.id })}>Remove</button>
            </div>
          ))}
        </section>
      ))}
      {known && !hosts.length && <p>No servers are named in your SSH settings. You can start a session on any server by its address.</p>}
      <section>
        <button onClick={() => onNew('')}>Connect to another server</button>
        <p className="soft">shellBay uses Windows’ own ssh and the servers in your SSH settings. It keeps no passwords or keys. When ssh needs a password, it asks in the terminal.</p>
      </section>
      {editing && <Forward first={editing} hosts={hosts} onClose={() => setEditing(null)} />}
    </div>
  )
}
