import { useEffect, useState } from 'react'
import type { CutChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Dialog } from './Dialog.tsx'
import { agentName, whatRuns } from './store.ts'

/** Something that was open when the PC went off, in shellBay or in a terminal outside it. */
export type Was = { id: string; project: string; root: string; title: string; what: string; asked: string; working: boolean; session?: Session; chat?: CutChat }

export const cutOff = (sessions: Session[], chats: CutChat[]): Was[] => {
  const here = new Set(sessions.filter((s) => s.open).map((s) => s.chatId))
  return [
    ...sessions.filter((s) => s.open && s.interrupted && s.endedAt !== null).map((s) => ({ id: s.id, project: s.project, root: s.projectRoot, title: s.title, what: whatRuns(s), asked: s.asked ?? '', working: !!s.midway, session: s })),
    ...chats.filter((c) => !here.has(c.chatId)).map((c) => ({ id: c.chatId, project: c.project, root: c.projectRoot, title: c.title, what: c.agent === 'shell' ? 'Terminal' : `${agentName(c)}, in ${c.app ? 'the Claude app' : 'another terminal'}`, asked: c.agent === 'shell' ? c.cwd : c.asked ?? '', working: c.working && c.agent !== 'shell', chat: c }))
  ]
}

/** Lists what was cut off by project, and opens what is ticked. */
export function Cut({ all, onOpen, onDrop, onClose }: { all: Was[]; onOpen(picked: Was[]): void; onDrop(): void; onClose(): void }) {
  const [off, setOff] = useState<Set<string>>(new Set()), [start, setStart] = useState<boolean | null>(null)
  useEffect(() => { void bay.withWindows().then(setStart, () => {}) }, [])
  const projects = [...Map.groupBy(all, (w) => w.root.toLowerCase()).values()].sort((a, b) => Number(b.some((w) => w.working)) - Number(a.some((w) => w.working)) || a[0].project.localeCompare(b[0].project))
  const picked = all.filter((w) => !off.has(w.id)), busy = all.filter((w) => w.working).length
  const set = (some: Was[], on: boolean) => setOff((was) => { const now = new Set(was); for (const w of some) on ? now.delete(w.id) : now.add(w.id); return now })
  return (
    <Dialog label="What you had open" className="cut" onClose={onClose}>
      <h2>What you had open</h2>
      <p>{all.length} {all.length === 1 ? 'session' : 'sessions'} in {projects.length} {projects.length === 1 ? 'project' : 'projects'} stopped when the PC or shellBay did.{busy > 0 && ` ${busy} ${busy === 1 ? 'was' : 'were'} still working. Reopening brings the chat back, and you tell it to go on.`}</p>
      <div className="which">
        {projects.map((g) => (
          <section key={g[0].root}>
            <label className="check"><input type="checkbox" checked={g.some((w) => !off.has(w.id))} onChange={(e) => set(g, e.target.checked)} /><b title={g[0].root}>{g[0].project}</b></label>
            {g.map((w) => (
              <label key={w.id} className="check was" title={w.chat?.agent === 'shell' ? w.chat.asked && 'It opens in its folder with this command typed in. Press Enter to run it.' : w.asked && `Last asked: ${w.asked.slice(0, 300)}`}>
                <input type="checkbox" checked={!off.has(w.id)} onChange={(e) => set([w], e.target.checked)} />
                <span><span>{w.title}</span><span className="soft">{w.what}{w.asked && `. ${w.asked}`}</span></span>
                {w.working && <em>Was working</em>}
              </label>
            ))}
          </section>
        ))}
      </div>
      {start !== null && <label className="check"><input type="checkbox" checked={start} onChange={(e) => void bay.withWindows(e.target.checked).then(setStart, () => {})} />Open shellBay when Windows starts</label>}
      <div className="actions">
        <button onClick={onDrop}>Don’t reopen any</button>
        <button onClick={onClose}>Not now</button>
        <button className="main" data-first disabled={!picked.length} onClick={() => onOpen(picked)}>Reopen {picked.length}</button>
      </div>
    </Dialog>
  )
}
