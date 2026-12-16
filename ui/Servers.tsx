import { useState } from 'react'
import type { ServerLook, Tunnel } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { useKept } from './useKept.ts'
import { useLook } from './useLook.ts'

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

const LOOKS: Record<ServerLook['state'], string> = { on: 'Online', 'sign-in': 'Online, needs a password', new: 'Not connected yet', changed: 'Different identity', off: 'Offline' }
const LOOK_DOT: Record<ServerLook['state'], string> = { on: 'done', 'sign-in': 'quiet', new: 'ended', changed: 'needs-you', off: 'ended' }
const size = (n: number) => { const gb = n / 2 ** 30; return gb >= 1000 ? `${(gb / 1024).toFixed(1)} TB` : `${gb >= 10 ? Math.round(gb) : gb.toFixed(1)} GB` }
const time = (s: number) => (s >= 172_800 ? `${Math.floor(s / 86_400)} days` : s >= 7200 ? `${Math.floor(s / 3600)} hours` : `${Math.max(1, Math.floor(s / 60))} min`)
const FULL = 90

/** How a server is doing, in one row of numbers. */
function Look({ l }: { l: ServerLook }) {
  const part = ([used, all]: [number, number]) => Math.round((100 * used) / all)
  const facts: [string, string, boolean?, string?][] = [
    ...(l.cpu !== null ? [['Processor', `${l.cpu}%`, l.cpu >= FULL] as [string, string, boolean]] : []),
    ...(l.memory ? [['Memory', `${part(l.memory)}%`, part(l.memory) >= FULL, `${size(l.memory[0])} of ${size(l.memory[1])}`] as [string, string, boolean, string]] : []),
    ...(l.disk ? [['Disk', `${part(l.disk)}%`, part(l.disk) >= FULL, `${size(l.disk[0])} of ${size(l.disk[1])}`] as [string, string, boolean, string]] : []),
    ...(l.heat !== null ? [['Temperature', `${l.heat} °C`, l.heat >= 80] as [string, string, boolean]] : []),
    ...(l.up !== null ? [['Running for', time(l.up)] as [string, string]] : [])
  ]
  return (
    <>
      {l.note && <p className="note">{l.note}</p>}
      {facts.length > 0 && <dl>{facts.map(([name, value, high, more]) => <div key={name}><dt>{name}</dt><dd className={high ? 'high' : ''}>{value}</dd>{more && <dd className="more">{more}</dd>}</div>)}</dl>}
      {l.restart && <p className="note">An update is waiting for this server to restart.</p>}
    </>
  )
}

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
  const { looks, asking, look } = useLook(hosts, !hidden && !!known)
  const go = (t: Parameters<typeof bay.ask>[0], o: object) => bay.ask(t, o).catch((e) => onError(e.message))
  const act = (t: Tunnel) => {
    if (t.state === 'sign-in') return <button className="main" onClick={() => void go('tunnel-sign-in', { id: t.id }).then((s) => s && onPick(s.id))}>Sign in</button>
    const on = t.state === 'on' || t.state === 'connecting' || t.state === 'waiting'
    return <button onClick={() => void go('tunnel', { id: t.id, on: !on })}>{on ? 'Disconnect' : 'Connect'}</button>
  }
  return (
    <div className="page servers" hidden={hidden}>
      {error && <p className="error" role="alert">{error}</p>}
      {hosts.map((h) => { const l = looks[h]; return (
        <section key={h}>
          <header>
            <div className="server"><h2>{h}</h2><span role="status"><i className={`dot ${l ? LOOK_DOT[l.state] : 'ended'}`} />{l ? LOOKS[l.state] : 'Checking'}{l?.os && `, ${l.os}`}</span></div>
            <button className="icon" disabled={asking.has(h)} onClick={() => void look(h)} aria-label={`Check ${h} again`} title="Check again"><svg viewBox="0 0 16 16" aria-hidden className={asking.has(h) ? 'turning' : ''}><path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5V5h-2.5" /></svg></button>
            <button onClick={() => setEditing({ ...EMPTY, host: h })}>Add a port forward</button><button className="main" onClick={() => onNew(h)}>New session</button>
          </header>
          {l && <Look l={l} />}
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
      ) })}
      {known && !hosts.length && <p>No servers are named in your SSH settings. You can start a session on any server by its address.</p>}
      <section>
        <button onClick={() => onNew('')}>Connect to another server</button>
        <p className="soft">shellBay uses Windows’ own ssh and the servers in your SSH settings. It keeps no passwords or keys. When ssh needs a password, it asks in the terminal.</p>
      </section>
      {editing && <Forward first={editing} hosts={hosts} onClose={() => setEditing(null)} />}
    </div>
  )
}
