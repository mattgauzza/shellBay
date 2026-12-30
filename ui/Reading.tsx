import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import gfm from 'remark-gfm'
import type { Change, Said } from '../shared/bridge.ts'
import { ChangeCard, Offer, Summarized, Todo } from './Change.tsx'
import type { Session } from '../shared/types.ts'
import { Command, Steps } from './Steps.tsx'
import { Find } from './Find.tsx'
import { linkFiles, wholeFile } from './links.ts'
import { quotesIn } from './attach.ts'
import { shellParts } from './shellmode.ts'
import { agentName } from './store.ts'
import { usePins, useVoice } from './useMessage.ts'

const EVERY_MS = 3000, SOON_MS = 1000
type Page = { said: Said[]; from: number }
type Props = {
  agent: Session['agent']; chatId: string; title: string
  /** One of the agents this chat started, instead of the chat itself. */
  helper?: string
  /** It may still grow, so it is read again. */
  live: boolean
  /** Opens a file it names. Without it, file names are plain text. */
  onFile?(name: string): void
  children?: ReactNode
  /** Something is about to be said, so it is read more often. */
  soon?: boolean
  /** Nothing was said in it yet, so its file may not be there. */
  fresh?: boolean
  /** It is read at once when this changes. */
  look?: string
  /** The page goes to its end when this changes. */
  jump?: number
  /** Without the line with its title. */
  bare?: boolean
  onSaid?(said: Said[]): void
  /** Goes on in a copy of the chat, which leaves this one as it is. */
  onSide?(): void
  /** Selected words of an answer, to quote in the next message. */
  onQuote?(text: string): void
  /** Starts a new session with a copy of the chat up to the message said at that time. */
  onFork?(at: number): void
  /** Starts a chat the agent offered. */
  onOffer?(title: string, prompt: string): Promise<void>
  /** Puts back what the agent changed in a file. Gives what went wrong, or null. */
  onUndo?(file: string, change: Change): Promise<string | null>
  /** Goes back to before one of your messages. */
  onRewind?(r: Rewind): void
  /** What comes after the last message, and what stays under the page. */
  /** What comes after the chat. As a function it is given the to-do list to put in sight, so it can go right above what the agent is doing. */
  tail?: ReactNode | ((plan: ReactNode) => ReactNode); foot?: ReactNode
  /** The agent is at work: its to-do list, while not all done, stays in sight above what it is doing. */
  pinPlan?: boolean
}
/** Going back to before a message: its text, the agent's answer before it (null at the start of the chat), and the changes made after it, the earliest first. */
export type Rewind = { text: string; before: number | null; changes: { file: string; change: Change; key: string }[] }
const keyOf = (x: Said) => `${x.at}|${x.text}|${JSON.stringify(x.change ?? null).length}`
const canUndo = (c?: Change) => !!c && c.kind !== 'delete' && (c.whole === undefined || !!c.created)
/** Notes that changes of a chat were undone. */
export function markUndone(chatId: string, keys: string[]) { const name = `undone ${chatId}`; let was: string[] = []; try { was = JSON.parse(localStorage.getItem(name) ?? '[]') } catch { /* starts again */ } localStorage.setItem(name, JSON.stringify([...new Set([...was, ...keys])].slice(-500))) }
/** The changes that were undone in a chat, kept on this PC. */
/** Questions the agent asked with its own tool, each with what was answered. */
function Answered({ said }: { said: Said }) {
  const items = (said.items ?? []) as unknown as { q: string; a: string }[]
  return <section className="answered" aria-label="Your answers"><h3>{items.length === 1 ? 'You answered' : 'You answered its questions'}</h3><dl>{items.map((x, n) => <div key={n}><dt>{x.q}</dt><dd>{x.a}</dd></div>)}</dl></section>
}
function useUndone(chatId: string) {
  const name = `undone ${chatId}`, read = () => { try { return new Set<string>(JSON.parse(localStorage.getItem(name) ?? '[]')) } catch { return new Set<string>() } }
  const [all, setAll] = useState(read)
  useEffect(() => setAll(read()), [chatId])
  const add = (keys: string[]) => { const next = new Set([...read(), ...keys]); localStorage.setItem(name, JSON.stringify([...next].slice(-500))); setAll(next) }
  return { undone: all, add }
}
const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const pic = (d: ReactNode) => <svg viewBox="0 0 16 16" aria-hidden>{d}</svg>
/** Copies a link's address, which is hard to select by hand. */
function CopyLink({ href, what = 'link' }: { href: string; what?: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t) }, [done])
  return <button className={`copy-link ${done ? 'done' : ''}`} aria-label={done ? 'Copied' : `Copy ${what}`} title={done ? 'Copied' : `Copy ${href}`} onClick={() => { bay.copy(href); setDone(true) }}>{done ? TICK : COPY}</button>
}
/** A short code in an answer, such as a sign-in code, a command or a name, is copied without selecting it. */
const copyable = (t: string) => t.trim().length > 0 && t.length <= 200 && !t.includes('\n')
const TICK = pic(<path d="M3.5 8.5l3 3 6-7" />)
const QUOTE = pic(<path d="M2.500 4h4v4c0 2.200-1.200 3.500-3.500 4M9.500 4h4v4c0 2.200-1.200 3.500-3.500 4" />)
const COPY = pic(<><rect x="5.500" y="5.500" width="8" height="8" rx="1.500" /><path d="M10.500 5.500v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></>)
const PIN = pic(<path d="M5.500 2.500h5M6.500 2.500v4L4 9.500h8l-2.500-3v-4M8 9.500v4.500" />)
const VOICE = pic(<path d="M2.500 6v4h2.500l3.500 3V3L5 6zM11 6a3 3 0 0 1 0 4M13 4a6 6 0 0 1 0 8" />)
const STOP = pic(<rect x="4.500" y="4.500" width="7" height="7" rx="1" />)
const FORK = pic(<><path d="M2 8h4l4-4h3.500M6 8l4 4h3.500" /><path d="M11.500 2l2 2-2 2M11.500 10l2 2-2 2" /></>)
const REWIND = pic(<><path d="M3 4v3.500h3.500" /><path d="M3.400 7.500A5 5 0 1 1 4.500 11" /></>)
const SIDE = pic(<><path d="M2.500 3h8v6h-4l-2.500 2V9H2.500z" /><path d="M12.500 6h1v6H12v2l-2.500-2H7.500" /></>)

/** Messages, with the steps between them gathered. */
/** A picture that was sent. A click opens it with the program Windows uses for pictures. */
export function Picture({ file, onFile }: { file: string; onFile?(f: string): void }) {
  const [shown, setShown] = useState<string | null | undefined>(undefined)
  useEffect(() => { let off = false; void bay.picture(file).catch(() => null).then((u) => { if (!off) setShown(u) }); return () => { off = true } }, [file])
  const name = file.split(/[\\/]/).pop()
  return <button className="picture" title={`${file}\nOpen it`} onClick={() => onFile?.(file)}>{shown ? <img src={shown} alt={`Picture ${name}`} /> : <span>{shown === null ? 'Picture not found' : 'Picture'}</span>}</button>
}

function gathered(said: Said[]): (Said | Said[])[] {
  const out: (Said | Said[])[] = []
  for (const s of said) {
    const last = out.at(-1)
    // a picture belongs to the message it was sent with
    if (s.picture) { const to = !Array.isArray(last) && last?.who === 'you' && Math.abs(s.at - last.at) < 60_000 ? last : null; if (to) { if (!to.pictures?.includes(s.picture)) to.pictures = [...(to.pictures ?? []), s.picture] } else out.push({ ...s, pictures: [s.picture] }); continue }
    if ((s.who !== 'ran' && s.who !== 'file') || s.change) out.push(s)
    else if (Array.isArray(last)) last.push(s)
    else out.push([s])
  }
  return out
}

/** How links, pictures and code in a message are shown. */
function partsOf(onFile?: (f: string) => void): Components {
  const link = (href: string | undefined, inside: ReactNode) => {
    if (href && /^https?:/i.test(href)) return <span className="weblink"><a href={href} title={href} onClick={(e) => { e.preventDefault(); bay.openLink(href) }} onAuxClick={(e) => e.preventDefault()}>{inside}</a><CopyLink href={href} /></span>
    // a file on this PC, also written as file:///M:/…
    return href && onFile && (/^file:\/\/\//i.test(href) || !/^[a-z][a-z0-9+.-]+:|^#/i.test(href)) ? <button className="link" title={`Open ${href}`} onClick={() => onFile(decodeURI(href))}>{inside}</button> : <>{inside}</>
  }
  return { a: ({ href, children }) => link(href, children), img: ({ src, alt }) => link(typeof src === 'string' ? src : undefined, alt || 'Picture'), code: ({ className, children }) => !className && onFile && typeof children === 'string' && !children.includes('\n') && wholeFile(children) ? <button className="link code-file" title={`Open ${children.trim()}`} onClick={() => onFile(children.trim())}><code>{children}</code></button> : !className && typeof children === 'string' && copyable(children) ? <span className="copyable"><code>{children}</code><CopyLink href={children} what="it" /></span> : <code className={className}>{/language-(?:bash|sh|shell|console|powershell|pwsh|ps1?)\b/.test(className ?? '') && typeof children === 'string' ? <Command text={children} /> : children}</code> }
}
const PLUGINS = [gfm], asIs = (u: string) => u
/** A message's words. Reading them is slow, so it is done again only when they change, not on every key typed below them. */
const Written = memo(function Written({ text, parts }: { text: string; parts: Components }) {
  return <Markdown remarkPlugins={PLUGINS} urlTransform={asIs} components={parts}>{linkFiles(text)}</Markdown>
})
/** The same function for as long as the page is open, which calls the newest one. Undefined while there is none. */
function useSame<A extends unknown[], R>(f: ((...a: A) => R) | undefined): ((...a: A) => R) | undefined {
  const now = useRef(f); now.current = f
  const same = useCallback((...a: A) => now.current!(...a), [])
  return f && same
}

/** A chat as a page to read. Nothing in it runs, and nothing is loaded from the internet. */
export function Reading({ agent, chatId, helper, title, live, onFile: openFile, children, soon = false, fresh = false, look: again = '', jump = 0, bare = false, onSaid, onSide: side, onFork: forkAt, onOffer: startOffer, onQuote, onUndo, onRewind, tail, foot, pinPlan = false }: Props) {
  const onFile = useSame(openFile), onSide = useSame(side), onFork = useSame(forkAt), onOffer = useSame(startOffer)
  const { undone, add: addUndone } = useUndone(helper ? `${chatId} ${helper}` : chatId)
  const [last, setLast] = useState<Page | null>(null), [earlier, setEarlier] = useState<Page[]>([]), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false), [away, setAway] = useState(false)
  const { pins, turn: turnPin, has } = usePins(helper ? `${chatId} ${helper}` : chatId), { reading, read: readAloud } = useVoice(), turn = useSame(turnPin)!, read = useSame(readAloud)!
  const box = useRef<HTMLDivElement>(null), atEnd = useRef(true), tall = useRef(0), text = useRef('')
  const heard = useRef(onSaid); heard.current = onSaid
  useEffect(() => {
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      try {
        const p: Page = await bay.history('read', { agent, chatId, helper })
        if (off) return
        const now = JSON.stringify(p)
        if (now !== text.current) { text.current = now; setLast(p) }
        heard.current?.(p.said)
        setWrong('')
      } catch (e: any) { if (!off) setWrong(e.message) }
      if (live && !off) timer = setTimeout(look, soon ? SOON_MS : EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [agent, chatId, helper, live, soon, again])
  // the part that is read again can move forward. What it left behind is read once more when asked for.
  const before = useMemo(() => (earlier.length && last && earlier.at(-1)!.from < last.from ? earlier : []), [earlier, last])
  const first = before[0]?.from ?? last?.from ?? 0
  const more = async () => {
    setBusy(true)
    tall.current = box.current?.scrollHeight ?? 0
    try { const p: Page = await bay.history('read', { agent, chatId, helper, upto: first }); setEarlier([p, ...before]) } catch (e: any) { setWrong(e.message) }
    setBusy(false)
  }
  useLayoutEffect(() => {
    const b = box.current
    if (!b) return
    if (tall.current) { b.scrollTop += b.scrollHeight - tall.current; tall.current = 0 } // what was in view stays there
    else if (atEnd.current) b.scrollTop = b.scrollHeight
  }, [last, earlier])
  // what comes after the messages changes too, and pictures of text get taller when the window gets narrow
  const pages = useRef<HTMLDivElement>(null)
  // Ctrl+F: 0 when closed, and counts up so it is chosen again
  const [finding, setFinding] = useState(0), fromHere = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const o = new ResizeObserver(() => { const b = box.current; if (b && atEnd.current) b.scrollTop = b.scrollHeight })
    o.observe(pages.current!); o.observe(box.current!)
    return () => o.disconnect()
  }, [])
  // words picked in an answer can be quoted
  const held = useRef(false), [picked, setPicked] = useState<{ text: string; words: string; x: number; y: number; under: boolean } | null>(null), view = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!onQuote) return
    // while the mouse is held to pick words, the button waits until it is let go
    const down = (e: MouseEvent) => { if (e.button === 0 && !(e.target as Element).closest?.('.quote-it')) { held.current = true; setPicked(null) } }
    const up = () => { held.current = false; look() }
    const look = () => {
      if (held.current) return
      const sel = getSelection(), text = sel && !sel.isCollapsed ? sel.toString().trim() : ''
      const node = sel?.anchorNode, inAnswer = node && (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest('.reading-view article.agent, .reading-view section.change')
      if (!text || !inAnswer || !view.current?.contains(inAnswer) || !sel!.rangeCount) { setPicked(null); return }
      const range = sel!.getRangeAt(0), box = view.current.getBoundingClientRect()
      // the buttons come right after where the picking ended, over what follows it. At the right edge they go under that line instead
      const r = [...range.getClientRects()].filter((x) => x.width > 0).at(-1) ?? range.getBoundingClientRect()
      // a part of a change says which file it is in
      const file = (inAnswer as HTMLElement).dataset.file
      const under = r.right - box.left + 4 + 160 > box.width
      setPicked({ text: file ? `In ${file}:\n${text}` : text, words: text, x: under ? Math.max(8, box.width - 168) : r.right - box.left + 4, y: under ? r.bottom - box.top + 4 : r.top + r.height / 2 - box.top, under })
    }
    document.addEventListener('selectionchange', look)
    document.addEventListener('mousedown', down, true)
    document.addEventListener('mouseup', up, true)
    return () => { document.removeEventListener('selectionchange', look); document.removeEventListener('mousedown', down, true); document.removeEventListener('mouseup', up, true) }
  }, [onQuote])
  const toEndButton = <button className="to-end" aria-label="Go to the end" title="Go to the end" onClick={() => toEnd()}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 3v9.500M4 8.500l4 4 4-4" /></svg></button>
  const toEnd = () => { const b = box.current; if (b) { atEnd.current = true; setAway(false); b.scrollTop = b.scrollHeight } }
  useEffect(() => { if (jump) toEnd() }, [jump])
  const all = useMemo(() => gathered([...before.flatMap((p) => p.said), ...(last?.said ?? [])]), [before, last]), none = !!last && !last.said.length && !before.length
  // only the latest to-do list is shown, since each one replaces the one before
  const lastTodo = all.findLastIndex((x) => !Array.isArray(x) && x.who === 'todo')
  const plan = lastTodo < 0 ? null : (all[lastTodo] as Said), pinned = !!plan && pinPlan && (plan.items ?? []).some((t) => t.state !== 'completed')
  // a list made before your last message may not fit it anymore
  const stale = pinned && all.slice(lastTodo + 1).some((x) => !Array.isArray(x) && x.who === 'you')
  const undo = useSame(onUndo && ((x: Said) => onUndo(x.text, x.change!).then((wrong) => { if (!wrong) addUndone([keyOf(x)]) })))
  const rewind = useSame(onRewind && ((i: number) => {
    const flat = all.flatMap((x, n) => (Array.isArray(x) ? x : [x]).map((y) => [y, n] as const))
    const before = all.slice(0, i).findLast((x): x is Said => !Array.isArray(x) && x.who === 'agent' && x.at > 0)
    const changes = flat.filter(([y, n]) => n > i && canUndo(y.change) && !undone.has(keyOf(y))).map(([y]) => ({ file: y.text, change: y.change!, key: keyOf(y) }))
    onRewind({ text: (all[i] as Said).text, before: before?.at ?? null, changes })
  }))
  const parts = useMemo(() => partsOf(onFile), [onFile]), written = useCallback((t: string) => <Written text={t} parts={parts} />, [parts])
  // kept while nothing in it changed: what is typed below draws this page again on every key
  const messages = useMemo(() => all.map((x, i) => Array.isArray(x) ? <Steps key={i} steps={x} onFile={onFile} onAll={(id) => bay.history('printed', { agent, chatId, helper, id })} /> : x.change ? <ChangeCard key={i} said={x} undone={undone.has(keyOf(x))} onUndo={undo && (() => undo(x))} onFile={onFile} />
    : x.who === 'qa' ? <Answered key={i} said={x} /> : x.who === 'recap' ? <p key={i} className="recap">{x.text}</p> : x.who === 'offer' ? <Offer key={i} said={x} onStart={onOffer} /> : x.who === 'error' ? <p key={i} className="failed"><b>Error from {agentName({ agent })}</b>{x.text}</p> : x.who === 'cmd' ? <div key={i} className="went">{x.text}{x.printed && <pre>{x.printed}</pre>}</div> : x.who === 'mark' ? <Summarized key={i} said={x} written={written} /> : x.who === 'todo' ? (i === lastTodo && !pinned ? <Todo key={i} said={x} /> : null) : x.who === 'other' ? (
    <details key={i} className="from"><summary>Message from <b>{x.from || 'another agent'}</b></summary>{written(x.text)}</details>
  ) : (
    <article key={i} className={x.who} aria-label={x.who === 'you' ? (helper ? 'Its task' : 'You') : x.who === 'plan' ? 'Plan' : agentName({ agent })}>
      {helper && x.who === 'you' && <h3>Its task</h3>}
      {x.who === 'plan' && <h3>Plan</h3>}
      {/* its pictures together at the top. Where each was put, its tag stays in the words */}
      {!!x.pictures?.length && <div className="sent-pictures">{x.pictures.map((f, n) => <Picture key={n} file={f} onFile={onFile} />)}</div>}
      {x.who === 'you' && x.printed !== undefined && x.text.startsWith('!') ? <ShellRun command={x.text.slice(1)} out={x.printed} />
        : <>{x.who === 'you' ? x.text && <Yours text={x.text} pictures={x.pictures} onFile={onFile} /> : written(x.text)}
          {x.who === 'you' && x.printed && <pre className="ran-here">{x.printed}</pre>}</>}
      <footer className={i === all.length - 1 ? 'stays' : ''}><button aria-label="Copy" title="Copy" onClick={() => bay.copy(x.text)}>{COPY}</button>
        {rewind && x.who === 'you' && x.at > 0 && <button aria-label="Rewind" title="Go back to before this message: undo the file changes made after it, and start again from here in a new session. This one stays as it is" onClick={() => rewind(i)}>{REWIND}</button>}
        {onFork && x.who === 'agent' && x.at > 0 && <button aria-label="Fork" title="Start a new session from this point. This one stays as it is" onClick={() => onFork(x.at)}>{FORK}</button>}
        {x.who === 'agent' && <button aria-label={reading === `${x.at} ${i}` ? 'Stop reading aloud' : 'Read aloud'} title={reading === `${x.at} ${i}` ? 'Stop reading aloud' : 'Read aloud'} onClick={() => read(`${x.at} ${i}`, x.text)}>{reading === `${x.at} ${i}` ? STOP : VOICE}</button>}
        <button className={has(x) ? 'on' : ''} aria-pressed={has(x)} aria-label="Pin" title={has(x) ? 'Unpin' : 'Pin to the top of this chat'} onClick={() => turn(x)}>{PIN}</button>
        {onSide && i === all.length - 1 && <button aria-label="Side chat" title="Ask in a side chat. It opens a copy of this chat, and this one stays as it is" onClick={onSide}>{SIDE}</button>}{x.at > 0 && <time>{stamp.format(x.at)}</time>}</footer>
    </article>
  )), [all, before, undone, pins, reading, agent, chatId, helper, lastTodo, pinned, parts, written, onFile, onSide, onFork, onOffer, undo, rewind, turn, read])
  return (
    <div className="reading-view" ref={view} onKeyDownCapture={(e) => { if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); e.stopPropagation(); if (!finding) fromHere.current = document.activeElement as HTMLElement | null; setFinding((n) => n + 1) } }}>
      {picked && onQuote && <div className={`quote-it ${picked.under ? 'under' : ''}`} style={{ left: picked.x, top: picked.y }} onMouseDown={(e) => e.preventDefault()}>
        <button title="Copy the words you picked" onClick={() => { bay.copy(picked.words); getSelection()?.removeAllRanges(); setPicked(null) }}>{COPY}Copy</button>
        <button title="Put the words you picked in your message, as a quote" onClick={() => { onQuote(picked.text); getSelection()?.removeAllRanges(); setPicked(null) }}>{QUOTE}Quote</button>
      </div>}
      {finding > 0 && <Find within={pages} again={`${all.length} ${last?.said.length ?? 0} ${earlier.length}`} asked={finding} more={first > 0} onClose={() => { setFinding(0); fromHere.current?.focus() }} />}
      {!bare && <header><b>{title}</b>{children}</header>}
      {pins.length > 0 && (
        <details className="pins"><summary>{pins.length === 1 ? '1 pinned message' : `${pins.length} pinned messages`}</summary>
          {pins.map((m) => <details key={`${m.at} ${m.text.slice(0, 40)}`}><summary><span>{m.text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>]+/g, '').trim().slice(0, 200)}</span><button onClick={(e) => { e.preventDefault(); turn(m) }}>Unpin</button></summary><div>{written(m.text)}</div></details>)}
        </details>
      )}
      <div className="scroll" ref={box} tabIndex={0} onScroll={(e) => { const b = e.currentTarget; atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40; setAway(!atEnd.current) }}>
        <div className="pages" ref={pages}>
          {wrong && !fresh && <p className="error" role="alert">{wrong}</p>}
          {!last && !wrong && !fresh && <p className="opening"><i className="spin" />Opening the chat</p>}
          {first > 0 && <button disabled={busy} onClick={() => void more()}>{busy ? 'Reading' : 'Show earlier'}</button>}
          {(none || (fresh && !last)) && !tail && <p>Nothing was said yet.</p>}
          {messages}
          {typeof tail === 'function' ? tail(pinned ? <Todo said={plan!} stale={stale} /> : null) : <>{pinned && <Todo said={plan!} stale={stale} />}{tail}</>}
        </div>
      </div>
      {/* just above the message box, however tall what is typed makes it */}
      {foot ? <div className="below">{away && toEndButton}{foot}</div> : away && toEndButton}
    </div>
  )
}

/** What was said, with each quote it carried shown as a quote. */
/** Where Claude wrote down that a picture was put in a message. */
const MARK = /\s*\[Image #(\d+)\]\s*/
/** Which of a message's pictures it shows where they were put, counted from 0. */
export const placed = (text: string) => new Set([...text.matchAll(new RegExp(MARK, 'g'))].map((m) => Number(m[1]) - 1))
/** A command typed after "!", with what it printed. */
export function ShellRun({ command, out, onStop }: { command: string; out: string | null; onStop?(): void }) {
  return <div className="shell-run"><p><b>!</b> {command}</p>{out === null ? <p className="running">Running{onStop && <button className="link" onClick={onStop}>Stop</button>}</p> : out && <pre>{out}</pre>}</div>
}

function Yours({ text: whole, pictures = [], onFile }: { text: string; pictures?: string[]; onFile?(f: string): void }) {
  // commands run before it came with it
  const parts = shellParts(whole), text = whole
  if (parts.some((x) => 'command' in x)) return <>{parts.map((x, i) => 'command' in x ? <ShellRun key={i} command={x.command} out={x.out} /> : <Yours key={i} text={x.text} pictures={pictures} onFile={onFile} />)}</>
  const { said, quotes } = quotesIn(text), bits = said.split(MARK)
  return <>{said && <div className="asis">{bits.map((b, i) => (i % 2 ? <span key={i} className="tag picture-tag" title={pictures[Number(b) - 1] ? `Picture ${b}, shown at the top of the message` : undefined}>Image {b}</span> : b))}</div>}{quotes.map((q) => <blockquote key={q.tag} className="quoted"><b>{q.tag}</b><span>{q.text}</span></blockquote>)}</>
}

/** What a command had printed when it ended. */
export function Printed({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  const [text, setText] = useState<string | null | undefined>(undefined)
  useEffect(() => { bay.output(id).then(setText, () => setText(null)) }, [id])
  return (
    <div className="reading-view">
      <header><b>{title}</b>{children}</header>
      <div className="scroll" tabIndex={0}>{text === undefined ? null : text ? <pre className="printed">{text}</pre> : <p className="none">What this printed was not kept.</p>}</div>
    </div>
  )
}
