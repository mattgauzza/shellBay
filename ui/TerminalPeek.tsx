// A terminal an agent opened, shown in the side panel of the chat that opened it: what it prints, as it prints it. It is typed in where it shows full size.
import { useEffect, useRef, useState } from 'react'
import type { Session } from '../shared/types.ts'

/** How often what it prints is looked at again, while the tab shows. */
const EVERY_MS = 1000

export function TerminalPeek({ all, onOpen }: { /** The terminals the chat opened. */ all: Session[]; onOpen(id: string): void }) {
  const [chosen, setChosen] = useState(all[0]?.id ?? ''), [text, setText] = useState(''), box = useRef<HTMLPreElement>(null)
  const t = all.find((x) => x.id === chosen) ?? all[0]
  useEffect(() => {
    if (!t) return
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      // not while the window is put away
      const s = document.hidden ? null : await bay.ask('screen', { id: t.id }).catch(() => null) as { rows?: { text: string }[] } | null
      if (off) return
      if (s?.rows) { const next = s.rows.map((r) => r.text).join('\n').replace(/\s+$/, ''); setText((was) => (was === next ? was : next)) }
      if (t.status !== 'ended') timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [t?.id, t?.status === 'ended'])
  // the newest lines are at the bottom, followed while Matt has not scrolled up
  const follow = useRef(true)
  useEffect(() => { const b = box.current; if (b && follow.current) b.scrollTop = b.scrollHeight }, [text])
  if (!t) return null
  return (
    <div className="scroll peek">
      {all.length > 1 && <select aria-label="Terminal" value={t.id} onChange={(e) => setChosen(e.target.value)}>{all.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>}
      <p className="what" title={t.command}>{t.command}</p>
      <pre ref={box} onScroll={(e) => { const b = e.currentTarget; follow.current = b.scrollTop + b.clientHeight >= b.scrollHeight - 8 }}>{text || (t.status === 'ended' ? 'It has ended.' : 'Nothing printed yet.')}</pre>
      <div className="peek-buttons">
        <button onClick={() => onOpen(t.id)} title="Show it full size, where it can be typed in">Open</button>
        <button onClick={() => void bay.ask('close', { id: t.id })} title="Stop it and take it out of the list">Close</button>
      </div>
    </div>
  )
}
