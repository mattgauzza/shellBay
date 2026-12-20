import { withYolo, yoloOn } from './yolo.ts'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { by, colorsOf, useColors } from './colors.ts'
import { ProjectSettings } from './ProjectSettings.tsx'
import type { About, Hit, Program } from '../shared/bridge.ts'
import { Programs } from './Programs.tsx'
import { Marked } from './Past.tsx'
import { Elsewhere, Here, type Opens } from './Rows.tsx'
import { ago, hostOf } from './Sidebar.tsx'
import { Launchers, type Tile } from './Launch.tsx'
import { Skeleton } from './Skeleton.tsx'
import { OTHER_AGENTS, agentName } from './store.ts'
import { useHistory } from './useHistory.ts'
import type { Was } from './Cut.tsx'
import { MoveHere, WasOpen } from './Offers.tsx'
import type { Place } from './useProjects.ts'

/** A project that has a page. The folder is where new sessions start, which can be one inside the project. */
export type Opened = { root: string; folder: string; name: string }
type Props = Opens & {
  hidden: boolean; of: Opened
  /** What runs and ran in it. Missing when nothing has yet. */
  place: Place | null
  programs: Program[]; onPrograms(): void; onProgram(p: Program): void
  installed: Record<string, boolean>; opening: string | null
  /** What was open in it when the PC went off. */
  cut: Was[]; onCut(): void; onReopenAll(): void
  onStart(command: string, folder: string, account?: string): Promise<void>
  /** Asks what to run. */
  onNew(folder: string): void
  onOpen(c: Hit): void; onMore(root: string): void; onGather(): void; onError(text: string): void
  /** Shows what changed since the last commit. */
  onReview(folder: string): void
}
const EVERY_MS = 15_000, SAVE_MS = 600
const AGENTS = [['claude', 'Claude'], ['codex', 'Codex'], ['copilot', 'Copilot']] as const

/** Everything about one project: what is open, what was before, and ways to start. */
export function Project({ cut, onCut, onReopenAll, hidden, of, place, programs, onPrograms, onProgram, installed, opening, onStart, onNew, onPick, onWatch, onShow, onOpen, onMore, onGather, onError, onReview }: Props) {
  const far = of.root.startsWith('ssh://'), folder = of.folder || of.root
  const [about, setAbout] = useState<About | null | undefined>(undefined), [accounts, setAccounts] = useState<string[]>([]), [text, setText] = useState(''), [setting, setSetting] = useState(false), [starting, setStarting] = useState(false)
  useEffect(() => { void bay.accounts().then(setAccounts, () => {}) }, [])
  useEffect(() => {
    if (hidden || far) return
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      clearTimeout(timer)
      if (document.visibilityState === 'visible') { const a = await bay.about(folder).catch(() => undefined); if (off) return; if (a !== undefined) setAbout(a) }
      clearTimeout(timer)
      timer = setTimeout(look, EVERY_MS)
    }
    void look()
    window.addEventListener('focus', look)
    return () => { off = true; clearTimeout(timer); window.removeEventListener('focus', look) }
  }, [hidden, folder])
  const { rows, error, more, loadMore } = useHistory(text, { agent: null, auto: false, root: of.root.toLowerCase() }, hidden)
  const last = useRef<Hit[] | null>(null)
  if (rows) last.current = rows // they stay while another tab is in front
  const words = text.trim().split(/\s+/).filter(Boolean), sessions = place?.sessions ?? []
  const open = new Set([...sessions.flatMap((s) => [s.id, s.chatId]), ...(place?.outside.map((c) => c.chatId) ?? [])])
  const found = last.current ?? [], known = new Set(found.map((c) => c.chatId))
  // what was just closed may not be in the history yet
  const past = [...(words.length ? [] : (place?.past ?? []).filter((c) => !known.has(c.chatId))), ...found].filter((c) => !open.has(c.chatId)).sort((a, b) => (words.length ? 0 : b.at - a.at))
  const start = async (command: string, account?: string) => { setStarting(true); try { await onStart(command, folder, account) } catch (e: any) { onError(e.message) } finally { setStarting(false) } }
  const elsewhere = (place?.outside.length ?? 0) + (place?.windows.length ?? 0), git = about?.git, gone = about === null

  useColors()
  const key = of.root.toLowerCase(), color = colorsOf([key]).get(key)
  if (setting && !hidden) return <ProjectSettings root={of.root} name={of.name} onClose={() => setSetting(false)} onError={onError} />
  return (
    <div className="page project-page" hidden={hidden} style={{ '--group': color } as CSSProperties}>
      <header>
        <h1>{of.name}</h1>
        <p>{folder}{git && <span>Branch: {git.branch}</span>}</p>
        {!far && !gone && <button onClick={() => bay.openFolder(folder)}>Open in Explorer</button>}
        <button onClick={() => setSetting(true)}>Project settings</button>
        {sessions.length > 0 && <button onClick={() => bay.popProject(of.root)} title="Shows this project in a window of its own. You can put it back any time">Move to a separate window</button>}
      </header>
      {gone ? <p className="error" role="alert">This folder is gone, so nothing can start in it. What was done here is below.</p> : (
        <section className="starts" aria-label="Start new">
          <h2>Start new</h2>
          <Launchers busy={starting} onStart={(t) => t.key === 'other' ? onNew(far ? of.root : folder) : void start(t.key === 'shell' ? '' : withYolo(t.key.split(' ')[0], t.key.split(' ')[0], yoloOn(t.key.split(' ')[0])), t.key.split(' ')[1] || undefined)} tiles={[
            ...(far ? [] : AGENTS.filter(([c]) => installed[c]).flatMap(([c, name]) => [undefined, ...(c === 'claude' ? accounts : [])].map((a): Tile => ({ key: `${c} ${a ?? ''}`, name: a ? `${name} ${a}` : name, sub: a ? `${c} · ${a} account` : c, agent: c })))),
            ...(far ? [] : OTHER_AGENTS.filter(([c]) => installed[c]).map(([c, name]): Tile => ({ key: c, name, sub: c, agent: c }))),
            ...(far ? [] : [{ key: 'shell', name: 'PowerShell', sub: 'A terminal here', plain: true, mark: '>_' }]),
            { key: 'other', name: far ? 'New session' : 'Something else', sub: far ? 'On the server' : 'Type any command', plain: true }
          ]} />
        </section>
      )}
      <WasOpen all={cut} project opening={opening} onChoose={onCut} onAll={onReopenAll} />
      <div className="halves">
        <div>
          <section>
            <header><h2>Open now</h2><MoveHere chats={place?.outside ?? []} onMove={onGather} /></header>
            <div className="card">
              {sessions.map((s) => <div key={s.id} className="with"><Here s={s} onPick={onPick} />{s.url && s.endedAt === null && hostOf(s.url) && <button onClick={() => bay.openLink(s.url!)}>Open {hostOf(s.url)}</button>}</div>)}
              {place && elsewhere > 0 && <><h4>In other terminals</h4><Elsewhere of={place} onWatch={onWatch} onShow={onShow} /></>}
              {!sessions.length && !elsewhere && <p className="none">Nothing is open in this project.</p>}
            </div>
          </section>
          {programs.length > 0 && (
            <section>
              <header><h2>Running in the background</h2></header>
              <div className="card"><Programs all={programs} onOpen={onProgram} onChange={onPrograms} onError={onError} /></div>
            </section>
          )}
          <section>
            <header><h2>Previous sessions</h2><input type="search" aria-label={`Search what was said in ${of.name}`} placeholder="Search what was said" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} /></header>
            <div className="card">
              {past.map((c) => {
                const line = c.line && c.who !== 'title' ? c.line : c.asked
                return (
                  <button key={c.chatId} className="one was" title={c.cwd} onClick={() => onOpen(c)}>
                    <b><Marked text={c.title || 'Untitled'} words={words} /></b><em>{opening === c.chatId ? 'Opening' : <><i className={by(c.agent)}>{agentName(c)}</i>, {ago(c.at)}</>}</em>
                    {line && line !== c.title && <span><Marked text={line} words={words} /></span>}
                  </button>
                )
              })}
              {!past.length && (error ? <p className="error" role="alert">{error}</p> : !last.current ? <Skeleton label="Looking for what was done here" rows={4} /> : <p className="none">{words.length ? `Nothing matches “${text.trim()}”` : 'Nothing yet. Sessions from shellBay and from other terminals are listed here.'}</p>)}
              {more && <button className="link further" onClick={loadMore}>Show more</button>}
              {!far && past.length > 0 && <button className="link further" onClick={() => onMore(of.root)}>Filter in History</button>}
            </div>
          </section>
        </div>
        {!far && !gone && (
          <div>
            <section>
              <h2>Note</h2>
              {about ? <Note key={about.root} root={about.root} first={about.note} onError={onError} /> : <Skeleton label="Looking at the project" rows={2} />}
            </section>
            {!!about?.scripts.length && (
              <section>
                <h2>Commands</h2>
                <div className="card">{about.scripts.map((x) => <button key={x.name} className="one was" disabled={starting} title={x.command} onClick={() => void start(x.command)}><b>{x.name}</b><em>Run</em><span>{x.what}</span></button>)}</div>
              </section>
            )}
            {git && (
              <section>
                <header><h2>{git.changed ? <>Not committed <span className="lines">{!!git.added && <ins>+{git.added}</ins>} {!!git.removed && <del>-{git.removed}</del>}</span></> : 'Everything is committed'}</h2>{git.changed > 0 && <button onClick={() => onReview(folder)}>Review {git.changed} {git.changed === 1 ? 'file' : 'files'}</button>}</header>
                {git.commits.length > 0 && <div className="card"><h4>Last commits</h4>{git.commits.map((c, i) => <p key={i} className="commit" title={c.text}><span>{c.text}</span><em>{ago(c.at)}</em></p>)}</div>}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** What the person wants to remember about a project. It is saved while they type. */
function Note({ root, first, onError }: { root: string; first: string; onError(text: string): void }) {
  const [text, setText] = useState(first), now = useRef(first), saved = useRef(first), timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const save = () => {
    clearTimeout(timer.current)
    const t = now.current
    if (t === saved.current) return
    saved.current = t
    void bay.note(root, t).then((ok) => { if (!ok) onError('The note could not be saved. Check that the disk is not full.') }, (e) => onError(e.message))
  }
  useEffect(() => save, [])
  return <textarea className="note-box" aria-label="Note" placeholder="What to do next, or what to remember" value={text} onChange={(e) => { setText(e.target.value); now.current = e.target.value; clearTimeout(timer.current); timer.current = setTimeout(save, SAVE_MS) }} onBlur={save} />
}
