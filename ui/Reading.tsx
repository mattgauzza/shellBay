import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import gfm from 'remark-gfm'
import type { Said } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { agentName } from './store.ts'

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
  /** What comes after the last message, and what stays under the page. */
  tail?: ReactNode; foot?: ReactNode
}
const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Commands and files between two messages, as one line that opens. */
function Steps({ steps }: { steps: Said[] }) {
  const ran = steps.filter((s) => s.who === 'ran').length, files = new Set(steps.filter((s) => s.who === 'file').map((s) => s.text)).size
  const label = [ran && `ran ${ran} ${ran === 1 ? 'command' : 'commands'}`, files && `used ${files} ${files === 1 ? 'file' : 'files'}`].filter(Boolean).join(', ')
  return <details className="steps"><summary>{label[0].toUpperCase() + label.slice(1)}</summary>{steps.map((s, i) => <pre key={i} className={s.who}>{s.text}</pre>)}</details>
}

/** Messages, with the steps between them gathered. */
function gathered(said: Said[]): (Said | Said[])[] {
  const out: (Said | Said[])[] = []
  for (const s of said) {
    const last = out.at(-1)
    if (s.who !== 'ran' && s.who !== 'file') out.push(s)
    else if (Array.isArray(last)) last.push(s)
    else out.push([s])
  }
  return out
}

/** A chat as a page to read. Nothing in it runs, and nothing is loaded from the internet. */
export function Reading({ agent, chatId, helper, title, live, onFile, children, soon = false, fresh = false, look: again = '', jump = 0, bare = false, onSaid, tail, foot }: Props) {
  const [last, setLast] = useState<Page | null>(null), [earlier, setEarlier] = useState<Page[]>([]), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false), [away, setAway] = useState(false)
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
  useEffect(() => {
    const o = new ResizeObserver(() => { const b = box.current; if (b && atEnd.current) b.scrollTop = b.scrollHeight })
    o.observe(pages.current!); o.observe(box.current!)
    return () => o.disconnect()
  }, [])
  const toEnd = () => { const b = box.current; if (b) { atEnd.current = true; setAway(false); b.scrollTop = b.scrollHeight } }
  useEffect(() => { if (jump) toEnd() }, [jump])
  const all = gathered([...before.flatMap((p) => p.said), ...(last?.said ?? [])]), none = !!last && !last.said.length && !before.length
  const link = (href: string | undefined, inside: ReactNode) => {
    if (href && /^https?:/i.test(href)) return <a href={href} title={href} onClick={(e) => { e.preventDefault(); bay.openLink(href) }} onAuxClick={(e) => e.preventDefault()}>{inside}</a>
    return href && onFile && !/^[a-z][a-z0-9+.-]+:|^#/i.test(href) ? <button className="link" title={`Open ${href}`} onClick={() => onFile(decodeURI(href))}>{inside}</button> : <>{inside}</>
  }
  const parts: Components = { a: ({ href, children }) => link(href, children), img: ({ src, alt }) => link(typeof src === 'string' ? src : undefined, alt || 'Picture') }
  return (
    <div className="reading-view">
      {!bare && <header><b>{title}</b>{children}</header>}
      <div className="scroll" ref={box} tabIndex={0} onScroll={(e) => { const b = e.currentTarget; atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40; setAway(!atEnd.current) }}>
        <div className="pages" ref={pages}>
          {wrong && !fresh && <p className="error" role="alert">{wrong}</p>}
          {!last && !wrong && !fresh && <p className="opening"><i className="spin" />Opening the chat</p>}
          {first > 0 && <button disabled={busy} onClick={() => void more()}>{busy ? 'Reading' : 'Show earlier'}</button>}
          {(none || (fresh && !last)) && !tail && <p>Nothing was said yet.</p>}
          {all.map((x, i) => Array.isArray(x) ? <Steps key={i} steps={x} /> : x.who === 'other' ? (
            <details key={i} className="from"><summary>Message from <b>{x.from || 'another agent'}</b></summary><Markdown remarkPlugins={[gfm]} urlTransform={(u) => u} components={parts}>{x.text}</Markdown></details>
          ) : (
            <article key={i} className={x.who} aria-label={x.who === 'you' ? (helper ? 'Its task' : 'You') : agentName({ agent })}>
              {helper && x.who === 'you' && <h3>Its task</h3>}
              {x.who === 'you' ? <p className="asis">{x.text}</p> : <Markdown remarkPlugins={[gfm]} urlTransform={(u) => u} components={parts}>{x.text}</Markdown>}
              <footer className={i === all.length - 1 ? 'stays' : ''}><button aria-label="Copy" title="Copy" onClick={() => bay.copy(x.text)}><svg viewBox="0 0 16 16" aria-hidden><rect x="5.500" y="5.500" width="8" height="8" rx="1.500" /><path d="M10.500 5.500v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></svg></button>{x.at > 0 && <time>{stamp.format(x.at)}</time>}</footer>
            </article>
          ))}
          {tail}
        </div>
      </div>
      {away && <button className="to-end" aria-label="Go to the end" title="Go to the end" onClick={toEnd}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 3v9.500M4 8.500l4 4 4-4" /></svg></button>}
      {foot}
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
