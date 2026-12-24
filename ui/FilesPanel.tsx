import { FILE } from './where.ts'
import { Browser } from './Browser.tsx'
import { useStore } from './store.ts'
import { Tools } from './Tools.tsx'
import { TabRow } from './TabRow.tsx'
import { Ideas } from './Ideas.tsx'
import { TerminalPeek } from './TerminalPeek.tsx'
import { useIdeas } from './ideas.ts'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { FileRow, Helper, Program, ShownFile } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Agents } from './Agents.tsx'
import { FileMenu, type MenuAt } from './FileMenu.tsx'
import { Programs } from './Programs.tsx'
import { ago } from './Sidebar.tsx'
import { Skeleton } from './Skeleton.tsx'
import { isAgent } from './store.ts'
import type { Files } from './useFiles.ts'
import { Usage, type Busy } from './Usage.tsx'
import { toTerminal, working as isWorking } from './toTerminal.ts'

/** A long list starts with this many. */
const FEW = 6
const Lines = ({ added, removed }: { added: number | null; removed: number | null }) => <span className="lines">{!!added && <ins>+{added}</ins>} {!!removed && <del>-{removed}</del>}</span>

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|svg|tiff?|heic|avif|psd|gdesign|drawio|excalidraw)$/i, TABLE = /\.(xlsx?|csv|tsv|ods)$/i, MEDIA = /\.(mp4|mov|webm|mkv|avi|mp3|wav|m4a|ogg|flac)$/i
/** What kind of thing a file is, at a glance. */
const Kind = ({ f }: { f: FileRow }) => (
  <svg className="kind" viewBox="0 0 16 16" aria-hidden>{PICTURE.test(f.name) ? <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="m2.500 11.500 3.500-3.500 2.500 2.500 2-2 3 3" /></>
    : TABLE.test(f.name) ? <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.500h12M2 9.700h12M6.500 3v10" /></>
    : MEDIA.test(f.name) ? <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="m6.500 5.700 4 2.300-4 2.300z" /></>
    : f.place ? (/\.\w{2,5}$/.test(f.name) ? <path d="m8 2 5.500 2.700v6.600L8 14l-5.500-2.700V4.700zM2.500 4.700 8 7.500l5.500-2.800M8 7.500V14" /> : <path d="M2 12.500v-9h4l1.500 1.700H14v7.300z" />)
    : <path d="M4 2h5l3.500 3.500V14H4zM9 2v3.500h3.500M6 8.500h4.500M6 11h4.500" />}</svg>
)

/** A list that can be folded. It remembers how it was left. */
function Part({ name, rows, open: first = true, row }: { name: string; rows: FileRow[]; open?: boolean; row(f: FileRow): React.ReactNode }) {
  const kept = `files part ${name}`, [open, setOpen] = useState(() => (localStorage.getItem(kept) ?? (first ? '1' : '0')) === '1'), [all, setAll] = useState(false)
  if (!rows.length) return null
  return (
    <section>
      <h3><button className="fold-part" aria-expanded={open} onClick={() => { setOpen(!open); localStorage.setItem(kept, open ? '0' : '1') }}><svg viewBox="0 0 16 16" aria-hidden><path d="m6 4.500 4 3.500-4 3.500" /></svg>{name}<em>{rows.length}</em></button></h3>
      {open && (all ? rows : rows.slice(0, FEW)).map(row)}
      {open && rows.length > FEW && <button className="rest" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${rows.length - FEW} more`}</button>}
    </section>
  )
}

const NARROW = 220, USUAL = 290, WIDTH = 'files width'
/** Chrome will not be narrower than about 515 pixels, so the panel, with its edges, is at least this wide while it shows. */
const CHROME_WIDEST_LEAST = 560
/** How wide the panel is. The edge is dragged or moved with the arrow keys, and a double click makes it wide and back. */
function useWidth(onClose: () => void) {
  const [width, setWidth] = useState(() => Math.max(NARROW, Number(localStorage.getItem(WIDTH)) || USUAL)), panel = useRef<HTMLElement>(null), before = useRef(USUAL)
  useEffect(() => { localStorage.setItem(WIDTH, String(width)) }, [width])
  const most = () => Math.max(NARROW, panel.current!.parentElement!.clientWidth - 320), to = (n: number) => setWidth(Math.round(Math.min(most(), Math.max(NARROW, n))))
  const edge = {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      const el = e.currentTarget, right = panel.current!.getBoundingClientRect().right, was = width
      let n = was
      const move = (m: PointerEvent) => { n = right - m.clientX; to(n) }
      el.setPointerCapture(e.pointerId)
      el.addEventListener('pointermove', move)
      // nearly shut is meant as shut. It opens again as wide as it was
      el.addEventListener('lostpointercapture', () => { el.removeEventListener('pointermove', move); if (n < NARROW / 2) { localStorage.setItem(WIDTH, String(was)); onClose() } }, { once: true })
    },
    onDoubleClick: () => { const wide = most() * 0.6; if (width < wide - 1) { before.current = width; to(wide) } else to(before.current) },
    onKeyDown: (e: KeyboardEvent) => { const step = { ArrowLeft: 20, ArrowRight: -20 }[e.key]; if (step) { e.preventDefault(); to(width + step) } }
  }
  return { width, panel, edge }
}

/** What the session on screen is working with. */
export function FilesPanel({ session, account, files: { view, isNew, markOpened, waiting }, busy, programs, onPrograms, onProgram, tab: wanted, onTab: turn, helpers, helper, onHelper, onClose, onReview, onError, onTerminal, opened = [], onOpen }: { /** It shows the chat's own terminal. */ onTerminal(): void; /** Terminals this chat opened. */ opened?: Session[]; onOpen?(id: string): void;  session: Session; /** Who a Claude chat is signed in as. Empty when that is not known. */ account: string; files: Files; busy: Busy | null; /** What runs by itself in its project. */ programs: Program[]; onPrograms(): void; onProgram(p: Program): void; tab: string; onTab(t: string): void; helpers: Helper[] | null; helper: string | null; onHelper(h: Helper): void; onClose(): void; onReview(): void; onError(text: string): void }) {
  const { id } = session, [menu, setMenu] = useState<MenuAt | null>(null)
  const [moving, setMoving] = useState(false)
  const terminal = () => { setMoving(true); toTerminal(session).then(onTerminal, (e: Error) => onError(e.message)).finally(() => setMoving(false)) }
  useEffect(() => setMenu(null), [id])
  const { width, panel, edge } = useWidth(onClose)
  const ask = (f: FileRow) => (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); const b = e.currentTarget.getBoundingClientRect(), byKey = !e.clientX && !e.clientY; setMenu({ f, x: byKey ? b.left + 20 : e.clientX, y: byKey ? b.bottom : e.clientY }) }
  const show = (f: FileRow) => void bay.view(id, f.file).then((wrong) => { if (wrong) onError(wrong); else markOpened(f.file) }, (e) => onError(e.message))
  /** What the agent points to is shown as it is meant to be seen. Other files can be code, which is never run. */
  const open = (f: FileRow) => (pointed.has(f.file) ? show(f) : bay.openFile(id, f.file))
  const pointed = new Set(view?.shown.map((f) => f.file))
  const reveal = (f: FileRow) => void bay.reveal(id, f.file).then((wrong) => { if (wrong) onError(wrong); else markOpened(f.file) }, (e) => onError(e.message))
  // a folder opens in Explorer anyway
  const more = (f: FileRow) => <>{!f.place && <button className="icon dots3" aria-label={`Open ${f.name} in Explorer`} title="Open in Explorer" onClick={() => reveal(f)}><svg className="line" viewBox="0 0 16 16" aria-hidden><path d="M2 12.500v-9h4l1.500 1.700H14v7.300z" /></svg></button>}<button className="icon dots3" aria-haspopup="menu" aria-label={`What to do with ${f.name}`} title="Open with, copy path" onClick={ask(f)}><svg viewBox="0 0 16 16" aria-hidden><circle cx="3.500" cy="8" r="1.200" /><circle cx="8" cy="8" r="1.200" /><circle cx="12.500" cy="8" r="1.200" /></svg></button></>
  /** A file can be dragged into the message box or a terminal. */
  const carry = (file: string) => ({ draggable: true, onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData(FILE, /^([a-z]:[\\/]|\\\\)/i.test(file) ? file : `${(view?.root ?? session.cwd).replace(/[\\/]$/, '')}\\${file.replaceAll('/', '\\')}`) } })
  const row = (f: FileRow) => (
    <div key={f.file} className="file-row" onContextMenu={ask(f)}>
      <button className="file" title={`Open ${f.file}. Drag it into the message box to refer to it`} onClick={() => open(f)} {...carry(f.file)}><b>{f.name}</b><Lines added={f.added} removed={f.removed} /><span>{f.folder || 'In this folder'}</span></button><span className="over">{more(f)}</span>
    </div>
  )
  const forYou = (f: ShownFile) => {
    const fresh = isNew(f)
    return (
      <div key={f.file} className={`file-row for-you ${fresh ? 'new' : ''}`} onContextMenu={ask(f)}>
        <button className="file" title={`${f.place ? `Open ${f.file} in Explorer` : `Open ${f.file}`}. Drag it into the message box to refer to it`} onClick={() => open(f)} {...carry(f.file)}>
          <Kind f={f} /><b>{f.name}</b>{fresh && <i className="dot needs-you" role="img" aria-label="New" />}<span>{[f.said > 0 && (ago(f.said) === 'now' ? 'Just now' : `${ago(f.said)} ago`), f.folder].filter(Boolean).join(', ') || 'In this folder'}</span>
        </button>{more(f)}
      </div>
    )
  }
  const ideas = useIdeas(id), { browserOn, browser } = useStore()
  // what the panel has around Chrome's place, measured, so Chrome's least width fits inside it
  const [edges, setEdges] = useState(0)
  useLayoutEffect(() => {
    const v = panel.current?.querySelector('.browser-view')
    if (v && panel.current) setEdges(Math.round(panel.current.getBoundingClientRect().width - v.getBoundingClientRect().width))
  }, [browser?.least, browser?.state, wanted])
  const tab = wanted === 'running' && !programs.length ? 'files' : wanted, agent = isAgent(session), working = helpers?.filter((h) => h.state === 'working').length
  return (
    <aside className="files" aria-label="Files" ref={panel} style={{ width: tab === 'browser' && browserOn ? Math.max(width, CHROME_WIDEST_LEAST, (browser?.least ?? 0) + edges) : width }}>
      <div className="edge" role="separator" aria-orientation="vertical" aria-label="Width of the files panel" aria-valuenow={width} tabIndex={0} title="Drag to change the width. Double-click for wide" {...edge} />
      <header>
        <div><b title={view?.root ?? session.cwd}>{view?.root ?? session.cwd}</b>{view ? view.branch && <span>Branch: {view.branch}</span> : <span>&nbsp;</span>}{account && <span className="whole" title={session.account ? `Your "${session.account}" Claude account` : 'Your default Claude account'}>Claude account: {account}</span>}</div>
        <button className="icon" onClick={onClose} aria-label="Hide files" title="Hide files"><svg viewBox="0 0 16 16" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
      </header>
      {session.engine && session.endedAt === null && <button className="to-terminal" title="Show this chat in the agent's own terminal. It goes on with the same chat" disabled={moving} onClick={terminal}>{isWorking(session) ? 'Stop and open in terminal' : 'Open in terminal'}</button>}
      <TabRow label="Show" now={tab}>{[['files', waiting ? `Files ${waiting}` : 'Files'], ...(session.engine ? [['ideas', ideas.length ? `Ideas ${ideas.length}` : 'Ideas']] : []), ...(isAgent(session) ? [['agents', working ? `Agents ${working}` : 'Agents']] : []), ['usage', 'Usage'], ...(session.agent === 'claude' || session.agent === 'codex' ? [['tools', 'Tools']] : []), ...(browserOn ? [['browser', 'Browser']] : []), ...(programs.length ? [['running', `Running ${programs.length}`]] : []), ...(opened.length ? [['opened', opened.length === 1 ? opened[0].title : `Terminals ${opened.length}`]] : [])].map(([t, name]) => <button key={t} aria-pressed={t === tab} onClick={() => turn(t)}>{name}</button>)}</TabRow>
      {tab === 'browser' && browserOn ? <Browser session={session} /> : tab === 'ideas' && session.engine ? <Ideas session={session} /> : tab === 'opened' && opened.length ? <TerminalPeek all={opened} onOpen={(x) => onOpen?.(x)} /> : tab === 'agents' && agent ? <Agents session={session} all={helpers} now={helper} onOpen={onHelper} /> : tab === 'tools' && (session.agent === 'claude' || session.agent === 'codex') ? <Tools session={session} /> : tab === 'usage' ? <Usage session={session} busy={busy} /> : tab === 'running' ? <div className="scroll"><section><h3>In the background</h3><Programs all={programs} onOpen={onProgram} onChange={onPrograms} onError={onError} /></section></div> : !view ? <div className="scroll"><Skeleton label="Looking at the files" rows={8} /></div> : <>
        {view.branch && <div className="changes"><span>{view.changed ? <>Changes <Lines added={view.added} removed={view.removed} /></> : 'No changes'}</span>{view.changed > 0 && <button onClick={onReview}>Review</button>}</div>}
        <div className="scroll">
          {agent && (
            <section className="to-you">
              <h3>Mentioned in the chat</h3>
              {view.shown.map(forYou)}
              {!view.shown.length && <p>Pictures, documents and builds the agent mentions show up here, so you can open them.</p>}
            </section>
          )}
          <Part key={`${id} edited`} name="Changed by the agent" rows={view.edited} row={row} />
          <Part key={`${id} others`} name={agent ? 'Also changed in this folder' : 'Changed'} rows={view.others} open={!agent} row={row} />
          <Part key={`${id} read`} name="Read" rows={view.read} open={false} row={row} />
          {!agent && !view.branch && !view.others.length && <p>This folder is not in git, so changes in it are not listed.</p>}
          {view.more > 0 && <p>and {view.more} more</p>}
        </div>
      </>}
      {menu && <FileMenu key={menu.f.file} of={id} at={menu} onOpen={open} onUsed={(f) => markOpened(f.file)} onClose={() => setMenu(null)} onError={onError} />}
    </aside>
  )
}
