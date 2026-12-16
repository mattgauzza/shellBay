import { useState } from 'react'
import type { Stored } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { useKept } from './useKept.ts'

const KEEP: [number, string][] = [[90, '90 days'], [365, '1 year'], [730, '2 years'], [0, 'Forever']]
const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.ceil(n / 1e3)} KB`)
const day = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
const many = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'session' : 'sessions'}`
const WHY = { first: '', many: ' That is more than usual for one cleanup.', clock: ' This PC’s clock moved a long way since the last cleanup, so check the date first.' }

/** What shellBay keeps, where, and for how long. */
export function Storage({ hidden, onDone }: { hidden: boolean; onDone(text: string): void }) {
  const { value: s, error, load } = useKept<Stored>(() => bay.history('storage'), 0)
  const [busy, setBusy] = useState(''), [sure, setSure] = useState(false), [find, setFind] = useState('')
  const go = async (what: string, t: Parameters<typeof bay.history>[0], o: object, said?: (r: any) => string) => {
    setBusy(what)
    try { const r = await bay.history(t, o); if (said) onDone(said(r)) } catch (e: any) { onDone(e.message) }
    setBusy('')
    load()
  }
  const move = async () => { const folder = await bay.pickFolder(''); if (folder) void go('move', 'move', { folder }, (to) => `Your history is now in ${to}`) }
  const projects = (s?.projects ?? []).filter((p) => `${p.name} ${p.root}`.toLowerCase().includes(find.trim().toLowerCase()))
  const limit = KEEP.find((k) => k[0] === s?.keepDays)?.[1]
  return (
    <div className="storage" hidden={hidden}>
      {error && <p className="error" role="alert">{error}</p>}
      {!s && !error && <p>Looking at what is kept</p>}
      {s && (
        <>
          {s.waiting && (
            <section className="asks" role="status">
              <h2>{many(s.waiting.count)} can be trimmed</h2>
              <p>{s.waiting.count === 1 ? 'It was' : 'They were'} last used more than {limit} ago.{WHY[s.waiting.why]} Trimming keeps the title, folder and dates, and removes what was said.</p>
              <div className="row"><button className="main" disabled={!!busy} onClick={() => setSure(true)}>Trim {s.waiting.count === 1 ? 'it' : 'them'}</button><button disabled={!!busy} onClick={() => void go('keep', 'keep', { days: 0 })}>Keep everything forever</button></div>
            </section>
          )}
          <section>
            <h2>On this PC</h2>
            <p>{many(s.chats)}{s.began > 0 && ` since ${day.format(s.began)}`}. The search takes {size(s.database)} and the copies of chats take {size(s.copies)}.</p>
            <div className="row"><code title={s.folder}>{s.folder}</code><button disabled={!!busy} onClick={() => void move()}>{busy === 'move' ? 'Moving' : 'Move'}</button></div>
            <p className="soft">Chats can hold passwords and keys. They are kept unencrypted, the same as the agents’ own files.</p>
          </section>
          <section>
            <h2>Keep whole sessions for</h2>
            <div className="kinds" role="group" aria-label="Keep whole sessions for">
              {KEEP.map(([days, name]) => <label key={days}><input type="radio" name="keep" checked={s.keepDays === days} disabled={!!busy} onChange={() => void go('keep', 'keep', { days })} /><span>{name}</span></label>)}
            </div>
            <p className="soft">Counted from when a session was last used. After that, its title, folder and dates stay, and its text goes. Collections are always kept whole. You are asked before the first cleanup.</p>
            <p className="soft">Claude deletes its old chats, so shellBay keeps a copy and puts it back when you continue one.</p>
          </section>
          <section>
            <h2>Backup</h2>
            <p>{s.backup ? `Names, collections and the timeline were backed up on ${day.format(new Date(`${s.backup}T12:00:00`))}. The last seven days are kept.` : 'The first backup of names, collections and the timeline is made today.'}</p>
          </section>
          <section>
            <h2>Projects to save</h2>
            <p className="soft">For a project that is off, only titles and dates are kept from now on. What was saved before stays until you delete it in History.</p>
            {s.projects.length > 8 && <input type="search" aria-label="Find a project" placeholder="Find a project" value={find} onChange={(e) => setFind(e.target.value)} />}
            <div className="list">
              {projects.map((p) => <label key={p.root.toLowerCase()} className="check" title={p.root}><input type="checkbox" checked={!s.off.includes(p.root.toLowerCase())} disabled={!!busy} onChange={(e) => void go('project', 'save-project', { root: p.root, on: e.target.checked })} /><b>{p.name}</b><span>{p.root}</span><em>{many(p.chats)}</em></label>)}
              {!projects.length && <p>{find ? `No project matches “${find.trim()}”` : 'Projects appear here after your chats are read.'}</p>}
            </div>
          </section>
          {sure && s.waiting && (
            <Dialog label="Trim old sessions?" onClose={() => setSure(false)}>
              <h2>Trim {many(s.waiting.count)}?</h2>
              <p>What was said in them can no longer be searched, and shellBay’s copies are removed. This cannot be undone. The agents’ own files are not touched.</p>
              <div className="actions"><button autoFocus onClick={() => setSure(false)}>Cancel</button><button className="main" onClick={() => { setSure(false); void go('clean', 'clean', {}, (n) => `Trimmed ${many(n)}`) }}>Trim</button></div>
            </Dialog>
          )}
        </>
      )}
    </div>
  )
}
