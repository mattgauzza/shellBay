import type { RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Dialog } from './Dialog.tsx'
import { ELSEWHERE } from './Sidebar.tsx'
import { agentName } from './store.ts'

/** What is open over the window. */
export type Open = { t: 'gather'; root?: string } | { t: 'cut'; root?: string } | { t: 'new'; folder: string; kind?: string; server?: string } | { t: 'permissions'; session: Session } | { t: 'take'; title: string; go(): void } | { t: 'which'; title: string; folder?: string | null } | { t: 'close'; session: Session } | { t: 'close-all'; name: string; sessions: Session[] } | null
type Props = { open: Open; set(o: Open): void; chats: RecentChat[]; onResume(c: RecentChat): void; onClose(s: Session): void; onCloseAll(name: string, sessions: Session[]): void; onReopen(s: Session): void; onShell(): void }

/** The questions asked before something that cannot simply be taken back. */
export function Prompts({ open, set, chats, onResume, onClose, onCloseAll, onReopen, onShell }: Props) {
  return (
    <>
      {open?.t === 'take' && (
        <Dialog label="Move this chat here?" onClose={() => set(null)}>
          <h2>Move this chat here?</h2>
          <p>“{open.title}” is open in another terminal. shellBay will end Claude there and continue the chat here. The other terminal window stays open.</p>
          <div className="actions">
            <button onClick={() => set(null)}>Cancel</button>
            <button className="main" autoFocus onClick={() => { set(null); open.go() }}>Move it here</button>
          </div>
        </Dialog>
      )}
      {open?.t === 'which' && (
        <Dialog label="What is in that terminal?" onClose={() => set(null)}>
          <h2>What is in that terminal?</h2>
          <p>shellBay cannot tell from its title{open.title && `, “${open.title}”`}. Choose the chat to continue here, or start a new PowerShell. A plain PowerShell cannot be moved with what is on its screen.</p>
          <div className="which">
            {[...chats].sort((a, b) => Number(b.cwd.toLowerCase() === open.folder?.toLowerCase()) - Number(a.cwd.toLowerCase() === open.folder?.toLowerCase())).map((c) => <button key={c.chatId} className="session" onClick={() => { set(null); onResume(c) }}><b>{c.title}</b><span className="under"><span>{agentName(c)} in {c.project}</span>{c.elsewhere && <em className={c.elsewhere}>{ELSEWHERE[c.elsewhere]}</em>}</span></button>)}
          </div>
          <div className="actions">
            <button onClick={() => set(null)}>Cancel</button>
            <button className="main" onClick={onShell}>New PowerShell</button>
          </div>
        </Dialog>
      )}
      {open?.t === 'close-all' && (
        <Dialog label={`Close ${open.name}?`} onClose={() => set(null)}>
          <h2>Close {open.name}?</h2>
          <p>This closes {open.sessions.length === 1 ? 'its tab' : `its ${open.sessions.length} tabs`} and ends what runs in {open.sessions.length === 1 ? 'it' : 'them'}. Still busy:</p>
          <ul>{open.sessions.filter((s) => s.status === 'working' || s.status === 'needs-you' || s.status === 'running').map((s) => <li key={s.id}>{s.title}</li>)}</ul>
          <div className="actions">
            <button onClick={() => set(null)}>Cancel</button>
            <button className="main" autoFocus onClick={() => { set(null); onCloseAll(open.name, open.sessions) }}>{open.sessions.length === 1 ? 'Close it' : `Close all ${open.sessions.length}`}</button>
          </div>
        </Dialog>
      )}
      {open?.t === 'close' && (
        <Dialog label="Close this session?" onClose={() => set(null)}>
          <h2>Close this session?</h2>
          <p>“{open.session.title}” is {open.session.status === 'working' ? 'still working' : 'waiting for you'}. Closing it ends {agentName(open.session)}.</p>
          <div className="actions">
            <button onClick={() => set(null)}>Cancel</button>
            <button className="main" autoFocus onClick={() => { set(null); onClose(open.session) }}>Close it</button>
          </div>
        </Dialog>
      )}
      {open?.t === 'permissions' && (
        <Dialog label="Reopen without permission checks?" onClose={() => set(null)}>
          <h2>Reopen without permission checks?</h2>
          <p>This session was started with an option that lets the agent act without asking you:</p>
          <code>{open.session.command}</code>
          <div className="actions">
            <button autoFocus onClick={() => set(null)}>Cancel</button>
            <button className="main" onClick={() => { set(null); onReopen(open.session) }}>Reopen it</button>
          </div>
        </Dialog>
      )}
    </>
  )
}
