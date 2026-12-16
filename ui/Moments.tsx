import { useEffect, useState } from 'react'
import type { Collection, Hit, Moment } from '../shared/bridge.ts'
import { Dialog } from './Dialog.tsx'
import { dayName, Past, timeOf, type Opening } from './Past.tsx'
import { whenHistory } from './store.ts'

const PAGE = 60
type Props = Opening & { onOpenAll(items: Hit[]): void; onAdd(items: Hit[]): void; onError(text: string): void }
const count = (n: number) => `${n} ${n === 1 ? 'session' : 'sessions'}`

/** Something the history keeps, read again whenever it changes. */
function useKept<T>(read: () => Promise<T>, key: unknown) {
  const [value, setValue] = useState<T | null>(null), [error, setError] = useState('')
  useEffect(() => {
    let on = true
    const load = () => void read().then((v) => { if (on) { setValue(v); setError('') } }, (e) => { if (on) setError(e.message) })
    load()
    const stop = whenHistory((e) => { if (e.t === 'changed') load() })
    return () => { on = false; stop() }
  }, [key])
  return { value, error }
}

/** What was open at each moment, the latest first. */
export function Timeline({ project, onOpenAll, onAdd, onError, ...opening }: Props & { project: string | null }) {
  const [limit, setLimit] = useState(PAGE), [picked, setPicked] = useState<number | null>(null)
  const { value, error } = useKept<Moment[]>(() => bay.history('moments', { limit }), limit)
  const all = (value ?? []).map((m) => (project ? { ...m, items: m.items.filter((i) => i.root.toLowerCase() === project) } : m)).filter((m) => m.items.length)
  const shown = picked ?? all[0]?.id
  return (
    <div className="days">
      {error && <p className="error" role="alert">{error}</p>}
      {all.map((m, i) => {
        const name = dayName(m.at), on = m.id === shown
        return (
          <div key={m.id}>
            {(i === 0 || dayName(all[i - 1].at) !== name) && <h2>{name}</h2>}
            <section className={`moment ${on ? 'on' : ''}`}>
              <div className="moment-top">
                <button className="past" aria-expanded={on} onClick={() => setPicked(on ? -1 : m.id)}><time>{timeOf(m.at)}</time><b>{count(m.items.length)}</b>{!on && <span className="line">{m.items.map((x) => x.title).join(', ')}</span>}</button>
                {on && <><button onClick={() => onAdd(m.items)}>Save as a collection</button><button className="main" onClick={() => onOpenAll(m.items)}>Reopen all</button></>}
              </div>
              {on && m.items.map((c) => <Past key={c.agent + c.chatId} c={c} timeless {...opening} />)}
            </section>
          </div>
        )
      })}
      {value && value.length === limit && <button onClick={() => setLimit(limit + PAGE)}>Show more</button>}
      {value && !all.length && <p>Nothing here yet. Each time a session opens or closes, what was open is kept here.</p>}
    </div>
  )
}

/** Named sets of sessions that can be opened together. */
export function Collections({ onOpenAll, onAdd: _, onError, ...opening }: Props) {
  const { value, error } = useKept<Collection[]>(() => bay.history('collections'), 0)
  const [naming, setNaming] = useState(false), [renaming, setRenaming] = useState<number | null>(null), [dropping, setDropping] = useState<Collection | null>(null)
  const ask = (t: Parameters<typeof bay.history>[0], o: object) => bay.history(t, o).catch((e) => onError(e.message))
  return (
    <div className="days">
      {error && <p className="error" role="alert">{error}</p>}
      <div className="collect"><button onClick={() => setNaming(true)}>Save what is open now</button></div>
      {value?.map((c) => (
        <section key={c.id} className="moment on">
          <div className="moment-top">
            {renaming === c.id
              ? <input className="rename" aria-label="Collection name" autoFocus defaultValue={c.name} onFocus={(e) => e.target.select()} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null) }}
                  onBlur={(e) => { setRenaming(null); if (e.target.value.trim() && e.target.value !== c.name) void ask('rename-collection', { id: c.id, name: e.target.value }) }} />
              : <h2>{c.name}<span>{count(c.items.length)}</span></h2>}
            <button onClick={() => setRenaming(c.id)}>Rename</button>
            <button onClick={() => setDropping(c)}>Delete</button>
            <button className="main" disabled={!c.items.length} onClick={() => onOpenAll(c.items)}>Reopen all</button>
          </div>
          {c.items.map((x) => <Past key={x.agent + x.chatId} c={x} timeless {...opening} tool={{ name: 'Take out of this collection', sign: '×', run: () => void ask('drop-from-collection', { id: c.id, item: { agent: x.agent, chatId: x.chatId } }) }} />)}
        </section>
      ))}
      {value?.length === 0 && <p>No collections yet. Save what is open now, or add chats with the + beside them in Chats.</p>}
      {naming && <AddTo items={null} onClose={() => setNaming(false)} />}
      {dropping && (
        <Dialog label="Delete this collection?" onClose={() => setDropping(null)}>
          <h2>Delete this collection?</h2>
          <p>“{dropping.name}” is removed. The chats in it stay in your history.</p>
          <div className="actions"><button autoFocus onClick={() => setDropping(null)}>Cancel</button><button className="main" onClick={() => { void ask('drop-collection', { id: dropping.id }); setDropping(null) }}>Delete</button></div>
        </Dialog>
      )}
    </div>
  )
}

/** Puts chats in a new collection or one that exists. Without any, it saves what is open now. */
export function AddTo({ items, onClose }: { items: Hit[] | null; onClose(): void }) {
  const { value } = useKept<Collection[]>(() => bay.history('collections'), 0), [name, setName] = useState(''), [error, setError] = useState('')
  const refs = items?.map(({ agent, chatId }) => ({ agent, chatId })), go = (p: Promise<unknown>) => void p.then(onClose, (e) => setError(e.message))
  const label = items?.length === 1 ? 'Add to a collection' : 'Save as a collection'
  return (
    <Dialog label={label} onClose={onClose}>
      <h2>{label}</h2>
      <form onSubmit={(e) => { e.preventDefault(); go(bay.history('save-collection', { name, items: refs, now: !items })) }}>
        <label className="field">New collection<input autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        {items && !!value?.length && <div className="which">{value.map((c) => <button type="button" key={c.id} className="session" onClick={() => go(bay.history('add-to-collection', { id: c.id, items: refs }))}><b>{c.name}</b><span className="under"><span>{count(c.items.length)}</span></span></button>)}</div>}
        <div className="actions"><button type="button" onClick={onClose}>Cancel</button><button className="main" disabled={!name.trim()}>Save</button></div>
      </form>
    </Dialog>
  )
}
