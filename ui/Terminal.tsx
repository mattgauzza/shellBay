import { FILE, typedPaths, whereAre } from './where.ts'
import { Waves } from './Waves.tsx'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal as Xterm, type ILink } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'react'
import type { Session } from '../shared/types.ts'
import { findFiles } from './links.ts'
import { agentName, isAgent, listen } from './store.ts'

const THEME = {
  background: '#13202a', foreground: '#e8eef2', cursor: '#e8eef2', cursorAccent: '#13202a', selectionBackground: '#41596a',
  black: '#22333f', red: '#ff8f7d', green: '#9fd8b4', yellow: '#ffcf7a', blue: '#8cc8f5', magenta: '#d8b0f0', cyan: '#86d8d8', white: '#dbe5ec',
  brightBlack: '#7a93a3', brightRed: '#ffb3a1', brightGreen: '#bdebcd', brightYellow: '#ffe0a3', brightBlue: '#b5dcfa', brightMagenta: '#e8cdf8', brightCyan: '#aeeaea', brightWhite: '#f6fafc',
  scrollbarSliderBackground: '#5a7384', scrollbarSliderHoverBackground: '#7a93a3', scrollbarSliderActiveBackground: '#b3c2cc'
}
const MOST_WRAPPED = 30

/** The terminal on screen, for the shortcuts in App. There is at most one per window. */
export let shown: { term: Xterm; session: Session } | null = null
/** Arrow keys in the list change the terminal without moving the focus into it. */
export const opening = { focus: true }
/** As many columns and lines as fit, with one column left empty so the text does not touch the scroll bar. */
function fitted(term: Xterm, fit: FitAddon) {
  const d = fit.proposeDimensions()
  if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows)) return
  const cols = Math.max(2, d.cols - 1)
  if (cols !== term.cols || d.rows !== term.rows) term.resize(cols, d.rows)
}
/** Puts the cursor where a message is typed, but never while a name is being typed. */
export function takeFocus(focus: () => void) {
  if (opening.focus && !document.activeElement?.matches('input')) focus()
  opening.focus = true
}

export function pasteText() {
  const at = shown
  if (!at) return
  void bay.paste().then((t) => {
    if (t) at.term.paste(t)
    // no text means it may be a picture, which the agents read from the clipboard themselves
    else if (isAgent(at.session)) bay.write(at.session.id, at.session.agent === 'claude' ? '\x1bv' : '\x16')
  })
}
/** Types something into the terminal on screen, without sending it. */
export function putText(text: string) { shown?.term.paste(text); shown?.term.focus() }
export function copyText() {
  if (!shown?.term.hasSelection()) return
  bay.copy(shown.term.getSelection())
  shown.term.clearSelection()
}

export function scrollTo(where: 'top' | 'bottom') { if (where === 'top') shown?.term.scrollToTop(); else shown?.term.scrollToBottom() }

/** The keeper's hidden screen already answers these questions. Answering twice would type into the program. */
function leaveAnswersToTheKeeper(term: Xterm) {
  const p = term.parser, yes = () => true
  for (const prefix of ['', '>', '=']) p.registerCsiHandler({ ...(prefix && { prefix }), final: 'c' }, yes)
  for (const prefix of ['', '?']) {
    p.registerCsiHandler({ ...(prefix && { prefix }), final: 'n' }, yes)
    p.registerCsiHandler({ ...(prefix && { prefix }), intermediates: '$', final: 'p' }, yes)
  }
  p.registerCsiHandler({ prefix: '>', final: 'q' }, yes)
  p.registerDcsHandler({ intermediates: '$', final: 'q' }, yes)
  for (const code of [10, 11, 12]) p.registerOscHandler(code, yes)
  p.registerOscHandler(4, (d) => d.includes('?'))
}

export function Terminal({ session, epoch, fontSize, build, loading, off, behind = false, onWake }: { /** The chat page is in front of it. It keeps its size and goes on drawing, because that page reads it. */ behind?: boolean; /** Nothing takes what is typed. */ off: boolean; /** Goes on with a chat that stopped. */ onWake(): void; /** It was asked to continue, and has not started yet. */ loading: boolean; session: Session; epoch: number; fontSize: number; build: number }) {
  const box = useRef<HTMLDivElement>(null), made = useRef<{ term: Xterm; fit: FitAddon } | null>(null), latest = useRef(session), seen = useRef(false)
  const [hint, setHint] = useState(''), [blank, setBlank] = useState(true)
  /** How far the view is from the ends, when it is not at the bottom. */
  const [away, setAway] = useState<{ top: boolean } | null>(null)
  latest.current = session
  const hidden = useRef(behind); hidden.current = behind
  const wake = useRef(onWake); wake.current = onWake
  const { id } = session, running = session.endedAt === null

  useEffect(() => {
    const openWeb = (e: MouseEvent, url: string) => { if (e.ctrlKey) bay.openLink(url) }
    const hover = (_e: MouseEvent, url: string) => setHint(`Ctrl+click to open ${url}`), leave = () => setHint('')
    const term = new Xterm({
      allowProposedApi: true, fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, monospace", fontSize, scrollback: 10_000, cursorBlink: true, theme: THEME,
      windowsPty: { backend: 'conpty', buildNumber: build },
      linkHandler: { activate: openWeb, hover, leave } // shows the real address of a link whose text says something else
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(new WebLinksAddon(openWeb, { hover, leave }))
    leaveAnswersToTheKeeper(term)
    term.open(box.current!)
    try {
      const gpu = new WebglAddon()
      gpu.onContextLoss(() => gpu.dispose())
      term.loadAddon(gpu)
    } catch { /* the slower drawing still works */ }
    fitted(term, fit)
    made.current = { term, fit }
    shown = { term, session: latest.current }
    Object.assign(window, { shellbayTerminal: term }) // read by the app tests
    // a key in a chat that stopped means to go on with it
    const write = (d: string) => { if (latest.current.endedAt === null) bay.write(id, d); else if (!d.startsWith('\x1b')) wake.current() }
    term.onData(write)
    term.onBinary(write)
    term.onResize(({ cols, rows }) => bay.resize(id, cols, rows))
    term.registerLinkProvider({
      provideLinks(y, done) {
        const b = term.buffer.active, wrapped = (n: number) => !!b.getLine(n)?.isWrapped
        let top = y - 1, text = ''
        while (top > 0 && y - top < MOST_WRAPPED && wrapped(top)) top--
        for (let n = top; n === top || (wrapped(n) && n - top < MOST_WRAPPED); n++) text += b.getLine(n)?.translateToString(false) ?? ''
        const found = findFiles(text)
        if (!found.length) return done(undefined)
        const at = (i: number) => ({ x: (i % term.cols) + 1, y: top + Math.floor(i / term.cols) + 1 })
        bay.filesExist(id, found.map((f) => f.text)).then((ok) => done(found.filter((_, i) => ok[i]).map((f): ILink => ({
          text: f.text, range: { start: at(f.start), end: at(f.end - 1) },
          activate: (e, t) => { if (e.ctrlKey) bay.openFile(id, t) }, hover: () => setHint(`Ctrl+click to open ${f.text}`), leave
        }))), () => done(undefined))
      }
    })
    // programs send setup codes long before anything can be seen
    seen.current = false
    const look = () => {
      if (seen.current) return
      const b = term.buffer.active
      for (let y = 0; y < term.rows && !seen.current; y++) seen.current = !!b.getLine(b.viewportY + y)?.translateToString(true).trim()
      if (seen.current) setBlank(false)
    }
    const where = () => { const { viewportY: y, baseY } = term.buffer.active; setAway((was) => (y >= baseY ? null : was?.top === (y === 0) ? was : { top: y === 0 })) }
    setAway(null)
    term.onScroll(where)
    box.current!.addEventListener('wheel', () => requestAnimationFrame(where), { passive: true })
    term.onWriteParsed(where)
    term.onWriteParsed(() => box.current?.classList.toggle('nothing-above', term.buffer.active.baseY === 0))
    const stop = listen(id, (e) => {
      if (e.t === 'data') term.write(e.data, look)
      if (e.t !== 'snapshot') return
      term.reset()
      if (term.cols !== e.cols || term.rows !== e.rows) term.resize(e.cols, e.rows)
      term.write(e.data, () => { look(); if (made.current?.term === term) fitted(term, fit) })
    })
    let wait: ReturnType<typeof setTimeout>
    const size = new ResizeObserver(() => { clearTimeout(wait); wait = setTimeout(() => fitted(term, fit), 60) })
    size.observe(box.current!)
    if (!hidden.current) takeFocus(() => term.focus())
    return () => {
      clearTimeout(wait)
      size.disconnect()
      stop()
      void bay.ask('detach', { id }).catch(() => {})
      if (shown?.term === term) shown = null
      made.current = null
      term.dispose()
    }
  }, [id])

  useEffect(() => { if (shown && shown.session.id === id) shown.session = session }, [session])
  const was = useRef(behind)
  useEffect(() => { if (was.current && !behind) made.current?.term.focus(); was.current = behind }, [behind])
  useEffect(() => { if (running) { seen.current = false; setBlank(true) } }, [running])
  useEffect(() => {
    const t = made.current?.term
    if (t) void bay.ask('attach', { id, cols: t.cols, rows: t.rows }).catch(() => {})
  }, [id, running, epoch])
  useEffect(() => {
    const m = made.current
    if (m && m.term.options.fontSize !== fontSize) {
      m.term.options.fontSize = fontSize
      fitted(m.term, m.fit)
    }
  }, [fontSize])

  return (
    <div aria-hidden={behind || undefined} className={`term ${off ? 'off' : ''} ${behind ? 'behind' : ''}`}
      onDragOver={(e) => { if (!behind && (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(FILE))) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
      onDrop={(e) => {
        // like other terminals, a file dropped on it is typed where it is
        if (behind) return
        const ours = e.dataTransfer.getData(FILE)
        if (ours) { e.preventDefault(); made.current?.term.paste(typedPaths([ours])); made.current?.term.focus(); return }
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        const files = [...e.dataTransfer.files], t = made.current?.term
        bay.window('front')
        void whereAre(files).then((l) => { if (l.length && t) { t.paste(typedPaths(l)); t.focus() } })
      }}
      onContextMenu={(e) => { e.preventDefault(); if (shown?.term.hasSelection()) copyText(); else pasteText() }}>
      <div className="screen" ref={box} />
      {((blank && running) || loading) && <div className="starting" role="status"><Waves /><p>{session.agent === 'command' ? 'Starting' : isAgent(session) && session.started ? 'Loading the chat' : `Starting ${agentName(session)}`}<i className="cursor" /></p></div>}
      {away && (
        <div className="jump">
          {!away.top && <button onMouseDown={(e) => e.preventDefault()} onClick={() => scrollTo('top')} title="Ctrl+Shift+Home"><svg viewBox="0 0 16 16" aria-hidden><path d="M8 13V3.5M4 7.5l4-4 4 4" /></svg>Top</button>}
          <button onMouseDown={(e) => e.preventDefault()} onClick={() => scrollTo('bottom')} title="Ctrl+Shift+End"><svg viewBox="0 0 16 16" aria-hidden><path d="M8 3v9.500M4 8.500l4 4 4-4" /></svg>Bottom</button>
        </div>
      )}
      {hint && <div className="hint">{hint}</div>}
    </div>
  )
}
