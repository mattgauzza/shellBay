import { useEffect, useState } from 'react'
import type { Project } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { LaunchChoice, type Tile } from './Launch.tsx'
import { ProjectPicker } from './ProjectPicker.tsx'
import { OTHER_AGENTS } from './store.ts'
import { withYolo, YOLO, yoloOn } from './yolo.ts'

const kindsOf = (installed: Record<string, boolean>): Record<string, string | null> => ({
  Claude: 'claude', Codex: 'codex', Copilot: 'copilot', ...Object.fromEntries(OTHER_AGENTS.filter(([c]) => installed[c]).map(([c, name]) => [name, c])), PowerShell: '', 'Other command': null,
})

const ADD = '+'

const HERE = 'This PC', OTHER = 'Another server'
type Props = { folder: string; /** Projects that are open now. */ known: Project[]; kind?: string; /** Empty to type one. */ server?: string; installed: Record<string, boolean>; onStart(command: string, cwd: string, server?: string, account?: string): Promise<void>; onClose(): void }

export function NewSession({ folder, known, kind: first, server: there, installed, onStart, onClose }: Props) {
  const KINDS = kindsOf(installed)
  const [kind, setKind] = useState(() => first ?? Object.keys(KINDS).find((k) => installed[KINDS[k] ?? '']) ?? 'PowerShell')
  const [command, setCommand] = useState(() => withYolo(KINDS[kind] ?? '', KINDS[kind] ?? '', yoloOn(KINDS[kind] ?? ''))), [cwd, setCwd] = useState(folder), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [hosts, setHosts] = useState<string[]>(there ? [there] : []), [where, setWhere] = useState(there === undefined ? HERE : there || OTHER), [typed, setTyped] = useState('')
  const [far, setFar] = useState(''), remote = where !== HERE
  useEffect(() => { void bay.servers().then((l) => setHosts([...new Set([...(there ? [there] : []), ...l])]), () => {}) }, [])
  const [accounts, setAccounts] = useState<string[]>([]), [account, setAccount] = useState(''), [name, setName] = useState('')
  const [emails, setEmails] = useState<Record<string, string>>({})
  useEffect(() => { void bay.accounts().then(setAccounts, () => {}); void bay.signedIn().then(setEmails, () => {}) }, [])
  const adding = account === ADD
  /** Claude can run the session on its cloud. Then this is the task, or a session to watch. */
  const [cloud, setCloud] = useState(false), [task, setTask] = useState('')
  const inCloud = cloud && kind === 'Claude' && !remote
  const program = KINDS[kind], other = program === null
  const start = async () => {
    if (other && !command.trim() && !remote) return setError('Type the command to run')
    if (inCloud && !task.trim()) return setError('Say what the cloud session should do, or paste a link to one')
    setBusy(true)
    try {
      if (remote) await onStart(kind === 'PowerShell' ? '' : command, far.trim(), where === OTHER ? typed : where)
      else {
        const own = name.trim().toLowerCase().replace(/\s+/g, '-')
        if (kind === 'Claude' && adding) { setAccounts(await bay.addAccount(own)); setAccount(own) }
        // PowerShell runs it, and takes what is in single quotes as it is
        const said = task.trim().replace(/\s+/g, ' ').replace(/['\u2018\u2019\u201A\u201B]/g, "''")
        await onStart(inCloud ? `${withYolo(command, 'claude', false).trim()} --cloud '${said}'` : kind === 'PowerShell' ? '' : command, cwd.trim().replace(/^"(.*)"$/, '$1'), undefined, kind === 'Claude' ? (adding ? own : account) || undefined : undefined)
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
        <LaunchChoice label="What to run" chosen={kind} onChoose={(t) => { setKind(t.key); setCommand(withYolo(KINDS[t.key] ?? '', KINDS[t.key] ?? '', yoloOn(KINDS[t.key] ?? ''))); setError('') }} tiles={Object.entries(KINDS).map(([name, c]): Tile => (
          c === '' ? { key: name, name: remote ? 'Shell' : name, sub: 'A terminal', plain: true, mark: '>_' } : c === null ? { key: name, name, sub: 'Any command you type', plain: true } : { key: name, name, sub: c, agent: c }
        ))} />
        {program && !remote && installed[program] === false && (
          <p className="note">{kind} is not installed on this PC. <button type="button" className="link" onClick={() => bay.installPage(program)}>How to install it</button></p>
        )}
        {kind === 'Claude' && !remote && (
          <label className="field">Claude account
            <select value={account} onChange={(e) => { setAccount(e.target.value); setError('') }}>
              <option value="">{emails[''] ? `${emails['']} (default)` : 'Default account'}</option>{accounts.map((a) => <option key={a} value={a}>{emails[a] ? `${emails[a]} (${a})` : a}</option>)}<option value={ADD}>Add another account</option>
            </select>
            {!adding && <small>The Claude sign-in this session uses. Each has its own plan, limits and chats.</small>}
          </label>
        )}
        {kind === 'Claude' && !remote && adding && <>
          <label className="field">Name for the account<input value={name} autoFocus spellCheck={false} placeholder="personal" onChange={(e) => { setName(e.target.value); setError('') }} /></label>
          <p className="note">Claude asks you to sign in when it opens. This account keeps its own sign-in, settings and chats.</p>
        </>}
        {kind === 'Claude' && !remote && <>
          <label className="check"><input type="checkbox" checked={cloud} onChange={(e) => { setCloud(e.target.checked); setError('') }} />Run it in Claude's cloud instead of on this PC</label>
          {cloud && <label className="field">What it should do<textarea rows={3} value={task} autoFocus spellCheck placeholder="Fix the failing tests and open a pull request" onChange={(e) => { setTask(e.target.value); setError('') }} /><small>Claude starts a cloud session for the project's repository, and this tab shows it. To watch one that already runs, paste its claude.ai/code link or ID instead.</small></label>}
        </>}
        {program && YOLO[program] && !inCloud && (
          <label className="check"><input type="checkbox" checked={command.includes(YOLO[program])} onChange={(e) => { localStorage.setItem(`yolo ${program}`, e.target.checked ? '1' : '0'); setCommand((c) => withYolo(c, program, e.target.checked)) }} />Let {kind} act without asking first (skips every permission question)</label>
        )}
        {kind !== 'PowerShell' && (
          <label className="field">Command
            <input value={command} spellCheck={false} placeholder={other ? 'npm run dev' : ''} onChange={(e) => { setCommand(e.target.value); setError('') }} />
          </label>
        )}
        {remote ? <label className="field">Folder on the server<input value={far} spellCheck={false} placeholder="~" onChange={(e) => { setFar(e.target.value); setError('') }} /></label> : <ProjectPicker folder={cwd} known={known} onChange={(f) => { setCwd(f); setError('') }} />}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="main" disabled={busy}>Start</button>
        </div>
      </form>
    </Dialog>
  )
}
