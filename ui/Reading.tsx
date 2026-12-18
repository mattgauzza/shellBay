import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import gfm from 'remark-gfm'
import type { Said } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Command, Steps } from './Steps.tsx'
import { Find } from './Find.tsx'
import { wholeFile } from './links.ts'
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
  /** Starts a new session with a copy of the chat up to the message said at that time. */
  onFork?(at: number): void
  /** What comes after the last message, and what stays under the page. */
  tail?: ReactNode; foot?: ReactNode
}
const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const pic = (d: ReactNode) => <svg viewBox="0 0 16 16" aria-hidden>{d}</svg>
const COPY = pic(<><rect x="5.500" y="5.500" width="8" height="8" rx="1.500" /><path d="M10.500 5.500v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></>)
const PIN = pic(<path d="M5.500 2.500h5M6.500 2.500v4L4 9.500h8l-2.500-3v-4M8 9.500v4.500" />)
const VOICE = pic(<path d="M2.500 6v4h2.500l3.500 3V3L5 6zM11 6a3 3 0 0 1 0 4M13 4a6 6 0 0 1 0 8" />)
const STOP = pic(<rect x="4.500" y="4.500" width="7" height="7" rx="1" />)
const FORK = pic(<><path d="M2 8h4l4-4h3.500M6 8l4 4h3.500" /><path d="M11.500 2l2 2-2 2M11.500 10l2 2-2 2" /></>)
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
    if (s.who !== 'ran' && s.who !== 'file') out.push(s)
    else if (Array.isArray(last)) last.push(s)
    else out.push([s])
  }
  return out
}

/** A chat as a page to read. Nothing in it runs, and nothing is loaded from the internet. */
export function Reading({ agent, chatId, helper, title, live, onFile, children, soon = false, fresh = false, look: again = '', jump = 0, bare = false, onSaid, onSide, onFork, tail, foot }: Props) {
  const [last, setLast] = useState<Page | null>(null), [earlier, setEarlier] = useState<Page[]>([]), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false), [away, setAway] = useState(false)
  const { pins, turn, has } = usePins(helper ? `${chatId} ${helper}` : chatId), { reading, read } = useVoice()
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
  const before = earlier.length && last && earlier.at(-1)!.from < last.from ? earlier : []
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
  const toEndButton = <button className="to-end" aria-label="Go to the end" title="Go to the end" onClick={() => toEnd()}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 3v9.500M4 8.500l4 4 4-4" /></svg></button>
  const toEnd = () => { const b = box.current; if (b) { atEnd.current = true; setAway(false); b.scrollTop = b.scrollHeight } }
  useEffect(() => { if (jump) toEnd() }, [jump])
  const all = gathered([...before.flatMap((p) => p.said), ...(last?.said ?? [])]), none = !!last && !last.said.length && !before.length
  const link = (href: string | undefined, inside: ReactNode) => {
    if (href && /^https?:/i.test(href)) return <a href={href} title={href} onClick={(e) => { e.preventDefault(); bay.openLink(href) }} onAuxClick={(e) => e.preventDefault()}>{inside}</a>
    // a file on this PC, also written as file:///M:/…
    return href && onFile && (/^file:\/\/\//i.test(href) || !/^[a-z][a-z0-9+.-]+:|^#/i.test(href)) ? <button className="link" title={`Open ${href}`} onClick={() => onFile(decodeURI(href))}>{inside}</button> : <>{inside}</>
  }
  const parts: Components = { a: ({ href, children }) => link(href, children), img: ({ src, alt }) => link(typeof src === 'string' ? src : undefined, alt || 'Picture'), code: ({ className, children }) => !className && onFile && typeof children === 'string' && !children.includes('\n') && wholeFile(children) ? <button className="link code-file" title={`Open ${children.trim()}`} onClick={() => onFile(children.trim())}><code>{children}</code></button> : <code className={className}>{/language-(?:bash|sh|shell|console|powershell|pwsh|ps1?)\b/.test(className ?? '') && typeof children === 'string' ? <Command text={children} /> : children}</code> }
  const written = (t: string) => <Markdown remarkPlugins={[gfm]} urlTransform={(u) => u} components={parts}>{t}</Markdown>
  return (
    <div className="reading-view" onKeyDownCapture={(e) => { if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); e.stopPropagation(); if (!finding) fromHere.current = document.activeElement as HTMLElement | null; setFinding((n) => n + 1) } }}>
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
          {all.map((x, i) => Array.isArray(x) ? <Steps key={i} steps={x} onFile={onFile} /> : x.who === 'other' ? (
            <details key={i} className="from"><summary>Message from <b>{x.from || 'another agent'}</b></summary>{written(x.text)}</details>
          ) : (
            <article key={i} className={x.who} aria-label={x.who === 'you' ? (helper ? 'Its task' : 'You') : agentName({ agent })}>
              {helper && x.who === 'you' && <h3>Its task</h3>}
              {x.pictures && <div className="sent-pictures">{x.pictures.map((f, n) => <Picture key={n} file={f} onFile={onFile} />)}</div>}
              {x.who === 'you' ? x.text && <p className="asis">{x.text}</p> : written(x.text)}
              {x.who === 'you' && x.printed && <pre className="ran-here">{x.printed}</pre>}
              <footer className={i === all.length - 1 ? 'stays' : ''}><button aria-label="Copy" title="Copy" onClick={() => bay.copy(x.text)}>{COPY}</button>
                {onFork && x.who === 'agent' && x.at > 0 && <button aria-label="Fork" title="Start a new session from this point. This one stays as it is" onClick={() => onFork(x.at)}>{FORK}</button>}
                {x.who === 'agent' && <button aria-label={reading === `${x.at} ${i}` ? 'Stop reading aloud' : 'Read aloud'} title={reading === `${x.at} ${i}` ? 'Stop reading aloud' : 'Read aloud'} onClick={() => read(`${x.at} ${i}`, x.text)}>{reading === `${x.at} ${i}` ? STOP : VOICE}</button>}
                <button className={has(x) ? 'on' : ''} aria-pressed={has(x)} aria-label="Pin" title={has(x) ? 'Unpin' : 'Pin to the top of this chat'} onClick={() => turn(x)}>{PIN}</button>
                {onSide && i === all.length - 1 && <button aria-label="Side chat" title="Ask in a side chat. It opens a copy of this chat, and this one stays as it is" onClick={onSide}>{SIDE}</button>}{x.at > 0 && <time>{stamp.format(x.at)}</time>}</footer>
            </article>
          ))}
          {tail}
        </div>
      </div>
      {/* just above the message box, however tall what is typed makes it */}
      {foot ? <div className="below">{away && toEndButton}{foot}</div> : away && toEndButton}
    </div>
  )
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
