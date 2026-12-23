// The Ideas tab of a chat's side panel: messages written for later, each in an editor that takes pictures, quotes and files as the message box does.
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import type { Session } from '../shared/types.ts'
import { attach, cutTag, overTag, type Attached } from './attach.ts'
import { addIdea, changeIdea, leftIdea, moveIdea, queueIdea, queuePlace, removeIdea, sendIdea, typedIn, useIdeas, type Idea } from './ideas.ts'
import { pastedPaths, pathsOf } from './keep.ts'
import { Picture } from './Reading.tsx'

const PLACES = ['Next', '2nd', '3rd']
const place = (n: number) => PLACES[n] ?? `${n + 1}th`

/** The text as the editor shows it: tags, and Markdown's marks, in color. It lies under the text box and gives it its height. */
function shown(text: string, files: Attached[]) {
  const tags = new Set(files.map((f) => f.tag))
  return text.split('\n').map((line, i, all) => {
    const heading = /^#{1,6}\s/.test(line)
    const bits = line.split(/(\[[^\]\n]+\]|`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((b, j) =>
      j % 2 === 0 ? b : tags.has(b) ? <mark key={j}>{b}</mark> : b.startsWith('`') ? <code key={j}>{b}</code> : b.startsWith('**') ? <b key={j}>{b}</b> : b)
    return <span key={i} className={heading ? 'h' : undefined}>{bits}{i < all.length - 1 ? '\n' : ''}</span>
  })
}

function IdeaBox({ s, idea, at, dragging, onDrag }: { s: Session; idea: Idea; at: number | null; dragging: string | null; onDrag(id: string | null): void }) {
  const box = useRef<HTMLTextAreaElement>(null), goes = useRef<number | null>(null), [wrong, setWrong] = useState('')
  useEffect(() => () => leftIdea(idea.id), [idea.id])
  useLayoutEffect(() => { const to = goes.current; if (to !== null) { goes.current = null; box.current?.setSelectionRange(to, to) } })
  const change = (to: Partial<Idea>) => changeIdea(s.id, idea.id, to)
  /** Files stand in the idea as a tag each, where the caret is. */
  const put = (paths: string[]) => {
    if (!paths.length) return
    let files = idea.files
    const tags = paths.map((p) => { const a = attach(p, files); files = [...files, a]; return a.tag }).join(' ') + ' '
    const t = box.current, from = t?.selectionStart ?? idea.text.length, to = t?.selectionEnd ?? from
    change({ text: idea.text.slice(0, from) + tags + idea.text.slice(to), files }); goes.current = from + tags.length
  }
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget, c = t.selectionStart
    // a tag goes as a whole, and the caret steps over it
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.altKey && c === t.selectionEnd) {
      const cut = cutTag(idea.text, c, idea.files, e.key === 'Backspace', e.ctrlKey)
      if (cut) { e.preventDefault(); change({ text: cut.text, files: cut.files }); goes.current = cut.at }
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey && !e.altKey && !e.ctrlKey && c === t.selectionEnd) {
      const to = overTag(idea.text, c, idea.files, e.key === 'ArrowLeft')
      if (to !== null) { e.preventDefault(); t.setSelectionRange(to, to) }
    } else if (e.key === 'Enter' && e.ctrlKey && idea.text.trim()) { e.preventDefault(); void sendIdea(s, idea) }
  }
  const paste = (e: ClipboardEvent) => {
    const got = [...e.clipboardData.files]
    if (!got.length || e.clipboardData.getData('text')) return
    e.preventDefault(); pastedPaths(got).then(put, (x: Error) => setWrong(x.message))
  }
  const drop = (e: DragEvent) => {
    if (dragging) { e.preventDefault(); if (dragging !== idea.id) moveIdea(s.id, dragging, idea.id); onDrag(null); return }
    const got = [...e.dataTransfer.files]
    if (!got.length) return
    e.preventDefault(); e.stopPropagation(); pathsOf(got).then(put, (x: Error) => setWrong(x.message))
  }
  const files = idea.files.filter((f) => idea.text.includes(f.tag) && f.quote === undefined)
  return (
    <div className={`idea ${at !== null ? 'queued' : ''} ${dragging === idea.id ? 'dragged' : ''}`} onDragOver={(e) => { if (dragging || e.dataTransfer.types.includes('Files')) e.preventDefault() }} onDrop={drop}>
      <header>
        <button className="icon grip" draggable aria-label="Move" title="Drag to change the order" onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDrag(idea.id) }} onDragEnd={() => onDrag(null)}><svg viewBox="0 0 16 16" aria-hidden><path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" /></svg></button>
        {at !== null && <span className="place">{place(at)}</span>}
      </header>
      <div className="ed">
        <pre aria-hidden>{shown(idea.text, idea.files)}{'\u200b'}</pre>
        <textarea ref={box} value={idea.text} rows={2} aria-label="Idea" placeholder="Write a message for later. Paste pictures, drop files" spellCheck
          onChange={(e) => change({ text: e.target.value, wrong: undefined })} onFocus={() => typedIn(s.id, idea.id)} onKeyDown={keys} onPaste={paste} />
      </div>
      {files.length > 0 && <div className="idea-files">{files.map((f) => f.picture ? <Picture key={f.tag} file={f.path} onFile={(x) => bay.openFile(s.id, x)} /> : <button key={f.tag} className="link" title={f.path} onClick={() => bay.openFile(s.id, f.path)}>{f.tag} {f.path.split(/[\\/]/).pop()}</button>)}</div>}
      {(wrong || idea.wrong) && <p role="alert">{wrong || idea.wrong}</p>}
      <footer>
        <button onClick={() => void bay.pickFiles(s.cwd).then(put, (x: Error) => setWrong(x.message))} title="Add files to this idea">Add files</button>
        <span />
        <button onClick={() => removeIdea(s.id, idea.id)} title="Delete this idea">Delete</button>
        <button onClick={() => queueIdea(s.id, idea.id, at === null)} disabled={!idea.text.trim()} title={at === null ? 'Send it when the agent is free, after the ones queued before it' : 'Keep it here without sending it'}>{at === null ? 'Queue' : 'Unqueue'}</button>
        <button className="primary" onClick={() => void sendIdea(s, idea)} disabled={!idea.text.trim()} title="Send it now (Ctrl+Enter)">Send</button>
      </footer>
    </div>
  )
}

export function Ideas({ session }: { session: Session }) {
  const list = useIdeas(session.id), [dragging, setDragging] = useState<string | null>(null)
  return (
    <div className="scroll ideas">
      {list.length === 0 && <p className="none">Write what you want to tell {session.agent === 'codex' ? 'Codex' : 'Claude'} later, without stopping it. Send it when you are ready, or queue it to go when it is free.</p>}
      {list.map((x) => <IdeaBox key={x.id} s={session} idea={x} at={queuePlace(list, x)} dragging={dragging} onDrag={setDragging} />)}
      <button className="new-idea" onClick={() => addIdea(session.id)}>New idea</button>
    </div>
  )
}
