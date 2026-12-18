// Asks before the part that keeps the sessions running is restarted on the new version.
import type { Session } from '../shared/types.ts'
import { Dialog } from './Dialog.tsx'
import { agentName, isAgent, statusText } from './store.ts'

const after = (s: Session) => (isAgent(s) && s.chatId ? 'Continues where it stopped' : s.agent === 'shell' ? 'Opens again in its folder' : 'Waits for you to start it again')
const BUSY = new Set(['working', 'needs-you', 'running', 'quiet'])

export function Renew({ version, sessions, onRestart, onClose }: { version: string; sessions: Session[]; onRestart(): void; onClose(): void }) {
  const open = sessions.filter((s) => s.endedAt === null && !s.remote), busy = open.filter((s) => BUSY.has(s.status)).length
  return (
    <Dialog label="Restart the background" className="renew" onClose={onClose}>
      <h2>Restart the background?</h2>
      <p>The part of shellBay that keeps your sessions running is still version {version}, so the fixes in this update are not working yet. Restarting it stops every session for a moment.{busy > 0 && ` ${busy === 1 ? 'One is' : `${busy} are`} still working and will be cut off, so you may want to wait until ${busy === 1 ? 'it is' : 'they are'} done.`}</p>
      {open.length > 0 && <table><thead><tr><th>Open now</th><th>After the restart</th></tr></thead><tbody>{open.map((s) => <tr key={s.id}><td><b>{s.title}</b><small>{agentName(s)}, {statusText(s).toLowerCase()}</small></td><td>{after(s)}</td></tr>)}</tbody></table>}
      <div className="buttons"><button onClick={onClose}>Not now</button><button className="main" data-first onClick={onRestart}>Restart</button></div>
    </Dialog>
  )
}
