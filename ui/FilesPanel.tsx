import { useEffect, useState } from 'react'
import type { FileRow, FilesView } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { isAgent } from './store.ts'

const EVERY_MS = 3000
const Lines = ({ added, removed }: { added: number | null; removed: number | null }) => <span className="lines">{!!added && <ins>+{added}</ins>} {!!removed && <del>-{removed}</del>}</span>

/** What the session on screen is working with. */
export function FilesPanel({ session, onClose, onError }: { session: Session; onClose(): void; onError(text: string): void }) {
  const [view, setView] = useState<FilesView | null>(null), [opening, setOpening] = useState(false), { id } = session
  useEffect(() => {
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const v = await bay.files(id).catch(() => null)
        if (off) return
        if (v) setView(v)
      }
      timer = setTimeout(look, EVERY_MS) // after the answer, so a slow one never piles up
    }
    setView(null)
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [id, session.chatId])

  const list = (name: string, rows: FileRow[], none?: string) => (rows.length > 0 || none) && (
    <section>
      <h3>{name}</h3>
      {rows.map((f) => (
        <button key={f.file} className="file" title={`Open ${f.file}`} onClick={() => bay.openFile(id, f.file)}>
          <b>{f.name}</b><Lines added={f.added} removed={f.removed} /><span>{f.folder}</span>
        </button>
      ))}
      {!rows.length && <p>{none}</p>}
    </section>
  )
  const show = (file: string, ask = false) => void bay.view(id, file, ask).then((wrong) => { if (wrong) onError(wrong) }, (e) => onError(e.message))
  const review = async () => {
    setOpening(true)
    const wrong = await bay.review(id).catch((e) => String(e.message))
    setOpening(false)
    if (wrong) onError(wrong)
  }
  const agent = isAgent(session)
  return (
    <aside className="files" aria-label="Files">
      <header>
        <div><b title={view?.root ?? session.cwd}>{view?.root ?? session.cwd}</b>{view?.branch && <span>Branch: {view.branch}</span>}</div>
        <button className="icon" onClick={onClose} aria-label="Hide files" title="Hide files"><svg viewBox="0 0 16 16" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
      </header>
      {!view ? <p className="opening"><i className="spin" />Looking at the files</p> : <>
        {view.branch && <div className="changes"><span>{view.changed ? <>Changes <Lines added={view.added} removed={view.removed} /></> : 'No changes'}</span>{view.changed > 0 && <button disabled={opening} onClick={() => void review()}>{opening ? 'Opening' : 'Review'}</button>}</div>}
        <div className="scroll">
          {view.shown.length > 0 && (
            <section>
              <h3>To look at</h3>
              {view.shown.map((f) => (
                <button key={f.file} className="file" title={`Open ${f.file}\nRight-click to choose the program`} onClick={() => show(f.file)} onContextMenu={(e) => { e.preventDefault(); show(f.file, true) }}><b>{f.name}</b><span>{f.folder}</span></button>
              ))}
            </section>
          )}
          {agent && list('Editing', view.edited, 'Nothing edited yet')}
          {agent && list('Read', view.read, view.readsKnown ? undefined : 'Codex does not record which files it reads')}
          {list(agent ? 'Also changed in this folder' : 'Changed', view.others)}
          {view.more > 0 && <p>and {view.more} more</p>}
        </div>
      </>}
    </aside>
  )
}
