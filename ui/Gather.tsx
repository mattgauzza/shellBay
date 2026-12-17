import { useState } from 'react'
import type { RecentChat } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { agentName } from './store.ts'

/** Why one cannot be moved now, if so. */
const held = (c: RecentChat) => (c.elsewhere === 'working' ? 'Working now' : c.place === 'background' ? 'Runs in the background' : '')

export const canMove = (c: RecentChat) => !c.auto && !held(c)

/** Moves chats from other terminals into shellBay, and closes the windows that leaves empty. */
export function Gather({ chats, onMove, onClose }: { chats: RecentChat[]; onMove(chats: RecentChat[], tidy: boolean): void; onClose(): void }) {
  // one in the Claude app is not a window that is in the way, and one that a script started would lose its settings
  const [off, setOff] = useState(() => new Set(chats.filter((c) => c.place === 'app' || c.auto).map((c) => c.chatId))), [tidy, setTidy] = useState(true)
  const picked = chats.filter((c) => !held(c) && !off.has(c.chatId))
  const set = (c: RecentChat, on: boolean) => setOff((was) => { const now = new Set(was); on ? now.delete(c.chatId) : now.add(c.chatId); return now })
  return (
    <Dialog label="Move chats into shellBay" className="cut" onClose={onClose}>
      <h2>Move chats into shellBay</h2>
      <p>Each one goes on here where it left off, and ends in the other terminal.</p>
      <div className="which">
        {[...Map.groupBy(chats, (c) => c.projectRoot.toLowerCase()).values()].map((l) => (
          <section key={l[0].projectRoot}>
            <b title={l[0].projectRoot}>{l[0].project}</b>
            {l.map((c) => (
              <label key={c.chatId} className="check was" title={c.asked && `You said: ${c.asked.slice(0, 300)}`}>
                <input type="checkbox" disabled={!!held(c)} checked={!held(c) && !off.has(c.chatId)} onChange={(e) => set(c, e.target.checked)} />
                <span><span>{c.title}</span><span className="soft">{agentName(c)}{c.place === 'app' && ', in the Claude app'}{c.auto && ', started by a script or schedule'}{c.asked && `. ${c.asked}`}</span></span>
                {held(c) && <em>{held(c)}</em>}
              </label>
            ))}
          </section>
        ))}
      </div>
      <label className="check"><input type="checkbox" checked={tidy} onChange={(e) => setTidy(e.target.checked)} />Close their windows when nothing else runs in them</label>
      <div className="actions">
        <button onClick={onClose}>Cancel</button>
        <button className="main" data-first disabled={!picked.length} onClick={() => onMove(picked, tidy)}>Move {picked.length}</button>
      </div>
    </Dialog>
  )
}
