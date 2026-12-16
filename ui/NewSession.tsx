import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'

const KINDS: Record<string, string | null> = { Claude: 'claude', Codex: 'codex', Copilot: 'copilot', PowerShell: '', 'Other command': null }

const ADD = '+'
const HERE = 'This PC', OTHER = 'Another server'
type Props = { folder: string; kind?: string; /** Empty to type one. */ server?: string; installed: Record<string, boolean>; onStart(command: string, cwd: string, server?: string, account?: string): Promise<void>; onClose(): void }

export function NewSession({ folder, kind: first, server: there, installed, onStart, onClose }: Props) {
  const [kind, setKind] = useState(() => first ?? Object.keys(KINDS).find((k) => installed[KINDS[k] ?? '']) ?? 'PowerShell')
  const [command, setCommand] = useState(KINDS[kind] ?? ''), [cwd, setCwd] = useState(folder), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [hosts, setHosts] = useState<string[]>(there ? [there] : []), [where, setWhere] = useState(there === undefined ? HERE : there || OTHER), [typed, setTyped] = useState('')
  const [far, setFar] = useState(''), remote = where !== HERE
  useEffect(() => { void bay.servers().then((l) => setHosts([...new Set([...(there ? [there] : []), ...l])]), () => {}) }, [])
  const [accounts, setAccounts] = useState<string[]>([]), [account, setAccount] = useState(''), [name, setName] = useState('')
  useEffect(() => { void bay.accounts().then(setAccounts, () => {}) }, [])
  const adding = account === ADD
  const program = KINDS[kind], other = program === null
  const start = async () => {
    if (other && !command.trim() && !remote) return setError('Type the command to run')
    setBusy(true)
    try {
      if (remote) await onStart(kind === 'PowerShell' ? '' : command, far.trim(), where === OTHER ? typed : where)
      else {
        const own = name.trim().toLowerCase().replace(/\s+/g, '-')
        if (kind === 'Claude' && adding) { setAccounts(await bay.addAccount(own)); setAccount(own) }
        await onStart(kind === 'PowerShell' ? '' : command, cwd.trim().replace(/^"(.*)"$/, '$1'), undefined, kind === 'Claude' ? (adding ? own : account) || undefined : undefined)
      }
    } catch (e: any) {
      setError(e.message)
      setBusy(false)
    }
  }
  return (
    <Dialog label="New session" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void start() }}>
        <h2>New session</h2>
        {(hosts.length > 0 || remote) && (
          <label className="field">Where
            <select value={where} onChange={(e) => { setWhere(e.target.value); setError('') }}>{[HERE, ...hosts, OTHER].map((h) => <option key={h}>{h}</option>)}</select>
          </label>
        )}
        {where === OTHER && <label className="field">Server<input value={typed} autoFocus spellCheck={false} placeholder="name@address" onChange={(e) => { setTyped(e.target.value); setError('') }} /></label>}
        <div className="kinds" role="radiogroup" aria-label="What to run">
          {Object.entries(KINDS).map(([name, c]) => (
            <label key={name}>
              <input type="radio" name="kind" checked={kind === name} autoFocus={kind === name} onChange={() => { setKind(name); setCommand(c ?? ''); setError('') }} />
              <span>{remote && name === 'PowerShell' ? 'Shell' : name}</span>
            </label>
          ))}
        </div>
        {program && !remote && installed[program] === false && (
          <p className="note">{kind} is not installed on this PC. <button type="button" className="link" onClick={() => bay.installPage(program)}>How to install it</button></p>
        )}
        {kind === 'Claude' && !remote && (
          <label className="field">Account
            <select value={account} onChange={(e) => { setAccount(e.target.value); setError('') }}>
              <option value="">Usual account</option>{accounts.map((a) => <option key={a}>{a}</option>)}<option value={ADD}>Add another account</option>
            </select>
          </label>
        )}
        {kind === 'Claude' && !remote && adding && <>
          <label className="field">Name for the account<input value={name} autoFocus spellCheck={false} placeholder="personal" onChange={(e) => { setName(e.target.value); setError('') }} /></label>
          <p className="note">Claude asks you to sign in when it opens. This account keeps its own sign-in, settings and chats.</p>
        </>}
        {kind !== 'PowerShell' && (
          <label className="field">Command
            <input value={command} spellCheck={false} placeholder={other ? 'npm run dev' : ''} onChange={(e) => { setCommand(e.target.value); setError('') }} />
          </label>
        )}
        {remote ? <label className="field">Folder on the server<input value={far} spellCheck={false} placeholder="~" onChange={(e) => { setFar(e.target.value); setError('') }} /></label> : <div className="field">
          <label htmlFor="folder">Folder</label>
          <div className="row">
            <input id="folder" value={cwd} spellCheck={false} onChange={(e) => { setCwd(e.target.value); setError('') }} />
            <button type="button" onClick={async () => { const f = await bay.pickFolder(cwd); if (f) { setCwd(f); setError('') } }}>Browse</button>
          </div>
        </div>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="main" disabled={busy}>Start</button>
        </div>
      </form>
    </Dialog>
  )
}
