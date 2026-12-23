import { useState, type ReactNode } from 'react'
import type { Said } from '../shared/bridge.ts'
import { changeVerb, counted, rowsOf } from './diff.ts'

const SHORT = 24
/** What an agent changed in a file, with a way to put it back. */
export function ChangeCard({ said, undone, onUndo, onFile }: { said: Said; undone: boolean; onUndo?(): Promise<void>; onFile?(f: string): void }) {
  const c = said.change!, rows = rowsOf(c), { added, removed } = counted(rows), [all, setAll] = useState(false), [busy, setBusy] = useState(false)
  const name = said.text.split(/[\\/]/).pop() || said.text, shown = all ? rows : rows.slice(0, SHORT)
  const canUndo = !undone && !!onUndo && c.kind !== 'delete' && (c.whole === undefined || c.created)
  return (
    <section className={`change ${undone ? 'undone' : ''}`} data-file={said.text} aria-label={`${changeVerb(c)} ${name}`}>
      <header>
        <span>{changeVerb(c)} {onFile ? <button className="link" title={`Open ${said.text}`} onClick={() => onFile(said.text)}>{name}</button> : <b>{name}</b>}</span>
        <span className="lines">{added > 0 && <ins>+{added}</ins>} {removed > 0 && <del>-{removed}</del>}</span>
        <i />
        {undone ? <span className="was">Undone</span> : canUndo && <button disabled={busy} title="Put this file back as it was before this change" onClick={() => { setBusy(true); void onUndo!().finally(() => setBusy(false)) }}>{busy ? 'Undoing' : 'Undo'}</button>}
      </header>
      {rows.length > 0 && <pre className="diff">{shown.map((r, i) => <span key={i} className={r.k === '+' ? 'add' : r.k === '-' ? 'del' : r.k === '~' ? 'gap' : ''}>{r.k === '~' ? (r.t || '⋯') : r.t || ' '}{'\n'}</span>)}</pre>}
      {rows.length > SHORT && <button className="link more" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${rows.length} lines`}</button>}
    </section>
  )
}

/** Where the chat was summarized to make room. What came before is only in the summary now. */
export function Summarized({ said, written }: { said: Said; written(t: string): ReactNode }) {
  return (
    <details className="summarized">
      <summary><span>The chat was summarized here to make room. {said.text ? 'The agent now works from the summary' : 'The agent now works from a summary'}</span></summary>
      {said.text ? <div className="summary-text">{written(said.text)}</div> : <p>The agent did not keep the summary in its chat file.</p>}
    </details>
  )
}

/** A to-do list the agent keeps while it works. */
export function Todo({ said, stale = false }: { said: Said; stale?: boolean }) {
  const items = said.items ?? [], done = items.filter((t) => t.state === 'completed').length
  return (
    <section className="todo" aria-label="To-do list">
      <h3>{stale ? 'To-do list from before your last message' : 'To-do list'} <span>{done} of {items.length} done</span></h3>
      {said.text && <p className="intro">{said.text}</p>}
      <ul>{items.map((t, i) => <li key={i} className={t.state}><i aria-hidden />{t.text}<span className="vh">{t.state === 'completed' ? ', done' : t.state === 'in_progress' ? ', working on it' : ''}</span></li>)}</ul>
    </section>
  )
}

/** A chat the agent offers to start for a side task: Matt starts it, or leaves it. */
export function Offer({ said, onStart }: { said: Said; onStart?(title: string, prompt: string): Promise<void> }) {
  const [state, setState] = useState<'' | 'starting' | 'started'>(''), [wrong, setWrong] = useState('')
  const start = () => { setState('starting'); setWrong(''); onStart!(said.text, said.prompt ?? said.text).then(() => setState('started'), (e: Error) => { setState(''); setWrong(e.message) }) }
  return (
    <section className="offer" aria-label="Offered chat">
      <p className="what">A new chat: <b>{said.text}</b></p>
      {said.prompt && <p className="prompt">{said.prompt}</p>}
      {onStart && <button onClick={start} disabled={state !== ''} title="Start a chat in this folder with this as its first message">{state === 'started' ? 'Started' : state === 'starting' ? 'Starting' : 'Start this chat'}</button>}
      {wrong && <p role="alert">{wrong}</p>}
    </section>
  )
}
