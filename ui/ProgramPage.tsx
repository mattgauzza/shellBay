import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Program, Says } from '../shared/bridge.ts'
import { Programs } from './Programs.tsx'
import { Skeleton } from './Skeleton.tsx'

const EVERY_MS = 1500

/** One program that runs by itself: what it prints, and what can be done with it. */
export function ProgramPage({ of: p, running, hidden, onChange, onError }: { of: Program; /** It was in the list at the last look. */ running: Program | null; hidden: boolean; onChange(): void; onError(text: string): void }) {
  const [says, setSays] = useState<Says | null>(null), [over, setOver] = useState(false), page = useRef<HTMLDivElement>(null), atEnd = useRef(true)
  useEffect(() => {
    if (hidden || over) return
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const now = await bay.says(p.pid, p.began).catch(() => undefined)
        if (off) return
        if (now === null) { setOver(true); return onChange() }
        if (now) setSays((was) => (was?.text === now.text && was.file === now.file && was.hidden === now.hidden ? was : now))
      }
      timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [p.pid, p.began, hidden, over])
  // the latest lines stay in view until the person scrolls up
  useLayoutEffect(() => { const e = page.current; if (e && atEnd.current) e.scrollTop = e.scrollHeight }, [says, hidden])
  const file = says?.file
  return (
    <div className="program-page" hidden={hidden}>
      <header>
        {over ? <div className="program"><i className="dot ended" /><b title={p.runs}>{p.runs}</b><span>It isn't running anymore</span></div> : <Programs all={[running ?? p]} onChange={onChange} onError={onError} />}
        <p title={p.folder}>{p.folder}<button className="link" onClick={() => bay.openFolder(p.folder)}>Open in Explorer</button></p>
      </header>
      <div className={`prints ${over ? 'over' : ''}`} ref={page} tabIndex={0} role="log" aria-label="What it prints" onScroll={(e) => { const t = e.currentTarget; atEnd.current = t.scrollHeight - t.scrollTop - t.clientHeight < 30 }}>
        {!says ? (over ? null : <Skeleton label="Reading what it prints" rows={6} />)
          : says.text ? <pre>{says.text}</pre>
          : <p>{says.hidden ? "It doesn't print anywhere that shellBay can read." : 'It has not printed anything yet.'}</p>}
      </div>
      {file && <footer title={file}>From {file}</footer>}
    </div>
  )
}
