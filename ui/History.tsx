import { useState } from 'react'
import type { Hit, HistoryFilter } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { AddTo, Collections, Timeline } from './Moments.tsx'
import { dayName, Past, type Opening } from './Past.tsx'
import { useHistory } from './useHistory.ts'

const KINDS: [HistoryFilter['agent'], string][] = [[null, 'All'], ['claude', 'Claude'], ['codex', 'Codex'], ['copilot', 'Copilot'], ['command', 'Commands']]
const VIEWS = ['Chats', 'Timeline', 'Collections'] as const
/** How many reads are worth mentioning. A few new chats are read in a moment. */
const WORTH = 200
const BIN = <svg viewBox="0 0 16 16" aria-hidden><path d="M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.5 9h6l.5-9" /></svg>

type Props = Opening & { project: string | null; /** It stays as it was while another tab is in front. */ hidden: boolean; onOpenAll(items: Hit[]): void; onError(text: string): void }

export function History({ project, hidden, onOpenAll, onError, ...opening }: Props) {
  const [view, setView] = useState<(typeof VIEWS)[number]>('Chats'), [adding, setAdding] = useState<Hit[] | null>(null), [deleting, setDeleting] = useState<Hit | null>(null)
  const more = { ...opening, onOpenAll, onAdd: setAdding, onError }
  return (
    <div className="history" hidden={hidden}>
      <div className="views" role="group" aria-label="View">{VIEWS.map((v) => <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>{v}</button>)}</div>
      <Chats project={project} hidden={view !== 'Chats'} onAdd={setAdding} onDelete={setDeleting} {...opening} />
      {view === 'Timeline' && <Timeline project={project} {...more} />}
      {view === 'Collections' && <Collections {...more} />}
      {deleting && (
        <Dialog label="Delete this from shellBay?" onClose={() => setDeleting(null)}>
          <h2>Delete this from shellBay?</h2>
          <p>“{deleting.title}” leaves the history, the timeline and your collections, and shellBay’s copy is removed. This cannot be undone.{deleting.agent !== 'command' && deleting.agent !== 'shell' && ' The agent’s own file is not touched.'}</p>
          <div className="actions"><button autoFocus onClick={() => setDeleting(null)}>Cancel</button><button className="main" onClick={() => { void bay.history('delete', { items: [{ agent: deleting.agent, chatId: deleting.chatId }] }).catch((e) => onError(e.message)); setDeleting(null) }}>Delete</button></div>
        </Dialog>
      )}
      {adding && <AddTo items={adding} onClose={() => setAdding(null)} />}
    </div>
  )
}

/** Every chat by day, and the search in what was said. */
function Chats({ project, hidden, onAdd, onDelete, ...opening }: Opening & { project: string | null; hidden: boolean; onAdd(items: Hit[]): void; onDelete(c: Hit): void }) {
  const [text, setText] = useState(''), [agent, setAgent] = useState<HistoryFilter['agent']>(null), [auto, setAuto] = useState(false)
  const { rows, error, reading, more, loadMore } = useHistory(text, { agent, auto, root: project })
  const words = text.trim().split(/\s+/).filter(Boolean)
  return (
    <div className="chats" hidden={hidden}>
      <div className="finder">
        <input type="search" autoFocus aria-label="Search everything said" placeholder="Search everything said" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="kinds" role="group" aria-label="Show">
          {KINDS.map(([k, name]) => <label key={name}><input type="radio" name="kind" checked={agent === k} onChange={() => setAgent(k)} /><span>{name}</span></label>)}
        </div>
        <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Automated runs</label>
      </div>
      {reading && reading.total > WORTH && reading.done < reading.total && <p className="reading" role="status"><progress max={reading.total} value={reading.done} />Looking through your chats: {reading.done.toLocaleString()} of {reading.total.toLocaleString()}</p>}
      <div className="days">
        {error && <p className="error" role="alert">{error}</p>}
        {rows?.map((c, i) => {
          const name = dayName(c.at)
          return (
            <div key={c.agent + c.chatId}>
              {(i === 0 || dayName(rows[i - 1].at) !== name) && <h2>{name}</h2>}
              <Past c={c} words={words} {...opening} tools={[{ name: 'Add to a collection', sign: '+', run: () => onAdd([c]) }, { name: 'Delete', sign: BIN, run: opening.openNow.has(c.chatId) ? null : () => onDelete(c) }]} />
            </div>
          )
        })}
        {more && <button onClick={loadMore}>Show more</button>}
        {rows?.length === 0 && !error && <p>{text.trim() ? `Nothing matches “${text.trim()}”` : reading ? 'Looking through your chats' : 'Nothing here yet. Chats and commands appear as you use them.'}</p>}
      </div>
    </div>
  )
}
