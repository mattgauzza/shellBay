import { useEffect, useState } from 'react'
import type { FileRow, FilesView, Helper } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Agents } from './Agents.tsx'
import { Skeleton } from './Skeleton.tsx'
import { isAgent } from './store.ts'
import { Usage, type Busy } from './Usage.tsx'

const EVERY_MS = 3000
/** The last look at each chat, shown at once when it is opened again. */
const before = new Map<string, FilesView>()
const Lines = ({ added, removed }: { added: number | null; removed: number | null }) => <span className="lines">{!!added && <ins>+{added}</ins>} {!!removed && <del>-{removed}</del>}</span>

/** What the session on screen is working with. */
export function FilesPanel({ session, busy, tab, onTab: turn, helpers, helper, onHelper, onClose, onReview, onError }: { session: Session; busy: Busy | null; tab: string; onTab(t: string): void; helpers: Helper[] | null; helper: string | null; onHelper(h: Helper): void; onClose(): void; onReview(): void; onError(text: string): void }) {
  const key = `${session.id} ${session.chatId}`, [view, setView] = useState<FilesView | null>(before.get(key) ?? null), { id } = session
  useEffect(() => {
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const v = await bay.files(id).catch(() => null)
        if (off) return
        if (v) { before.set(key, v); setView(v) }
      }
      timer = setTimeout(look, EVERY_MS) // after the answer, so a slow one never piles up
    }
    setView(before.get(key) ?? null)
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
  const agent = isAgent(session), working = helpers?.filter((h) => h.state === 'working').length
  return (
    <aside className="files" aria-label="Files">
      <header>
        <div><b title={view?.root ?? session.cwd}>{view?.root ?? session.cwd}</b>{view ? view.branch && <span>Branch: {view.branch}</span> : <span>&nbsp;</span>}</div>
        <button className="icon" onClick={onClose} aria-label="Hide files" title="Hide files"><svg viewBox="0 0 16 16" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
      </header>
      <div className="views" role="group" aria-label="Show">{[['files', 'Files'], ...(isAgent(session) ? [['agents', working ? `Agents ${working}` : 'Agents']] : []), ['usage', 'Usage']].map(([t, name]) => <button key={t} aria-pressed={t === tab} onClick={() => turn(t)}>{name}</button>)}</div>
      {tab === 'agents' && agent ? <Agents session={session} all={helpers} now={helper} onOpen={onHelper} /> : tab === 'usage' ? <Usage session={session} busy={busy} /> : !view ? <div className="scroll"><Skeleton label="Looking at the files" rows={8} /></div> : <>
        {view.branch && <div className="changes"><span>{view.changed ? <>Changes <Lines added={view.added} removed={view.removed} /></> : 'No changes'}</span>{view.changed > 0 && <button onClick={onReview}>Review</button>}</div>}
        <div className="scroll">
          {view.shown.length > 0 && (
            <section>
              <h3>To look at</h3>
              {view.shown.map((f) => (
                <button key={f.file} className="file" title={`Open ${f.file}\nRight-click to choose the program`} onClick={() => show(f.file)} onContextMenu={(e) => { e.preventDefault(); show(f.file, true) }}><b>{f.name}</b><span>{f.folder}</span></button>
              ))}
            </section>
          )}
          {agent && list('Editing', view.edited, 'No direct edits yet')}
          {agent && list('Read', view.read, view.readsKnown ? undefined : 'Codex does not record which files it reads')}
          {list(agent ? 'Also changed in this folder' : 'Changed', view.others)}
          {!agent && !view.branch && !view.others.length && !view.shown.length && <p>This folder is not in git, so changes in it are not listed.</p>}
          {view.more > 0 && <p>and {view.more} more</p>}
        </div>
      </>}
    </aside>
  )
}
