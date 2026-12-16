import { useState } from 'react'
import { Dialog } from './Dialog.tsx'

const KINDS: Record<string, string | null> = { Claude: 'claude', Codex: 'codex', Copilot: 'copilot', PowerShell: '', 'Other command': null }

type Props = { folder: string; kind?: string; installed: Record<string, boolean>; onStart(command: string, cwd: string): Promise<void>; onClose(): void }

export function NewSession({ folder, kind: first, installed, onStart, onClose }: Props) {
  const [kind, setKind] = useState(() => first ?? Object.keys(KINDS).find((k) => installed[KINDS[k] ?? '']) ?? 'PowerShell')
  const [command, setCommand] = useState(KINDS[kind] ?? ''), [cwd, setCwd] = useState(folder), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const program = KINDS[kind], other = program === null
  const start = async () => {
    if (other && !command.trim()) return setError('Type the command to run')
    setBusy(true)
    try {
      await onStart(kind === 'PowerShell' ? '' : command, cwd.trim().replace(/^"(.*)"$/, '$1'))
    } catch (e: any) {
      setError(e.message)
      setBusy(false)
    }
  }
  return (
    <Dialog label="New session" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void start() }}>
        <h2>New session</h2>
        <div className="kinds" role="radiogroup" aria-label="What to run">
          {Object.entries(KINDS).map(([name, c]) => (
            <label key={name}>
              <input type="radio" name="kind" checked={kind === name} autoFocus={kind === name} onChange={() => { setKind(name); setCommand(c ?? ''); setError('') }} />
              <span>{name}</span>
            </label>
          ))}
        </div>
        {program && installed[program] === false && (
          <p className="note">{kind} is not installed on this PC. <button type="button" className="link" onClick={() => bay.installPage(program)}>How to install it</button></p>
        )}
        {kind !== 'PowerShell' && (
          <label className="field">Command
            <input value={command} spellCheck={false} placeholder={other ? 'npm run dev' : ''} onChange={(e) => { setCommand(e.target.value); setError('') }} />
          </label>
        )}
        <div className="field">
          <label htmlFor="folder">Folder</label>
          <div className="row">
            <input id="folder" value={cwd} spellCheck={false} onChange={(e) => { setCwd(e.target.value); setError('') }} />
            <button type="button" onClick={async () => { const f = await bay.pickFolder(cwd); if (f) { setCwd(f); setError('') } }}>Browse</button>
          </div>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="main" disabled={busy}>Start</button>
        </div>
      </form>
    </Dialog>
  )
}
