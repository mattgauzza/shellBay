import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import type { Said } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { agentName } from './store.ts'

const EVERY_MS = 3000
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
    if (s.who === 'you' || s.who === 'agent') out.push(s)
    else if (Array.isArray(last)) last.push(s)
    else out.push([s])
  }
  return out
}

/** A chat as a page to read. Nothing in it runs, and nothing is loaded from the internet. */
export function Reading({ agent, chatId, helper, title, live, onFile, children }: Props) {
  const [last, setLast] = useState<Page | null>(null), [earlier, setEarlier] = useState<Page[]>([]), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null), atEnd = useRef(true), tall = useRef(0), text = useRef('')
  useEffect(() => {
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      try {
        const p: Page = await bay.history('read', { agent, chatId, helper })
        if (off) return
        const now = JSON.stringify(p)
        if (now !== text.current) { text.current = now; setLast(p) }
        setWrong('')
      } catch (e: any) { if (!off) setWrong(e.message) }
      if (live && !off) timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [agent, chatId, helper, live])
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
  const link = (href: string | undefined, inside: ReactNode) => {
    if (href && /^https?:/i.test(href)) return <a href={href} title={href} onClick={(e) => { e.preventDefault(); bay.openLink(href) }} onAuxClick={(e) => e.preventDefault()}>{inside}</a>
    return href && onFile && !/^[a-z][a-z0-9+.-]+:|^#/i.test(href) ? <button className="link" title={`Open ${href}`} onClick={() => onFile(decodeURI(href))}>{inside}</button> : <>{inside}</>
  }
  return (
    <div className="reading-view">
      <header><b>{title}</b>{children}</header>
      <div className="scroll" ref={box} tabIndex={0} onScroll={(e) => { const b = e.currentTarget; atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40 }}>
        <div className="pages">
          {wrong && <p className="error" role="alert">{wrong}</p>}
          {!last && !wrong && <p className="opening"><i className="spin" />Opening the chat</p>}
          {first > 0 && <button disabled={busy} onClick={() => void more()}>{busy ? 'Reading' : 'Show earlier'}</button>}
          {last && !last.said.length && !before.length && <p>Nothing was said yet.</p>}
          {gathered([...before.flatMap((p) => p.said), ...(last?.said ?? [])]).map((x, i) => Array.isArray(x) ? <Steps key={i} steps={x} /> : (
            <article key={i} className={x.who}>
              <h3>{x.who === 'you' ? (helper ? 'Its task' : 'You') : agentName({ agent })}{x.at > 0 && <time>{stamp.format(x.at)}</time>}</h3>
              {x.who === 'you' ? <p className="asis">{x.text}</p> : <Markdown remarkPlugins={[gfm]} urlTransform={(u) => u} components={{ a: ({ href, children }) => link(href, children), img: ({ src, alt }) => link(typeof src === 'string' ? src : undefined, alt || 'Picture') }}>{x.text}</Markdown>}
            </article>
          ))}
        </div>
      </div>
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
