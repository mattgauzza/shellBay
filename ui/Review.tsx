import { useEffect, useRef, useState } from 'react'
import type { Compared } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'

type Line = { kind: 'in' | 'out' | 'same' | 'at'; before: number | null; after: number | null; text: string }
/** Git's way of writing a comparison, as lines with their numbers. */
export function linesOf(text: string): Line[] {
  let before = 0, after = 0
  return text.split('\n').flatMap((l): Line[] => {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/.exec(l)
    if (at) { before = +at[1]; after = +at[2]; return [{ kind: 'at', before: null, after: null, text: at[3] }] }
    if (l[0] === '+') return [{ kind: 'in', before: null, after: after++, text: l.slice(1) }]
    if (l[0] === '-') return [{ kind: 'out', before: before++, after: null, text: l.slice(1) }]
    return l[0] === ' ' ? [{ kind: 'same', before: before++, after: after++, text: l.slice(1) }] : []
  })
}

/** Everything that changed since the last commit, inside shellBay. */
export function Review({ session, onClose }: { session: Session; onClose(): void }) {
  const [files, setFiles] = useState<Compared[] | null>(null), [wrong, setWrong] = useState(''), [at, setAt] = useState(0), body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let off = false
    bay.review(session.id).then((f) => { if (!off) setFiles(f) }, (e) => { if (!off) setWrong(e.message) })
    return () => { off = true }
  }, [session.id])
  useEffect(() => { body.current?.focus() }, [files])
  const f = files?.[Math.min(at, files.length - 1)]
  const key = (e: React.KeyboardEvent) => {
    const n = e.key === 'Escape' ? onClose() : e.altKey && e.key === 'ArrowDown' ? 1 : e.altKey && e.key === 'ArrowUp' ? -1 : null
    if (n && files) { e.preventDefault(); setAt(Math.max(0, Math.min(files.length - 1, at + n))) }
  }
  return (
    <div className="review" onKeyDown={key}>
      <div className="names">
        <header><b>Changes since the last commit</b></header>
        <div className="scroll">
          {files?.map((x, i) => (
            <button key={x.file} className="file" aria-current={i === at} onClick={() => setAt(i)} title={x.file}>
              <b>{x.name}</b><span className="lines">{!!x.added && <ins>+{x.added}</ins>} {!!x.removed && <del>-{x.removed}</del>}</span><span>{x.folder}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="change">
        <header>
          <b>{f ? f.name : 'Review'}</b><span>{f?.folder}</span>
          {f && <button onClick={() => bay.openFile(session.id, f.file)}>Open file</button>}
          <button onClick={onClose}>Back to the session</button>
        </header>
        <div className="scroll" tabIndex={0} ref={body} key={f?.file}>
          {wrong ? <p>{wrong}</p> : !files ? <p className="opening"><i className="spin" />Comparing</p> : !f ? <p>Nothing has changed.</p> : !f.text ? <p>This file cannot be shown as text.</p> : (
            <table><tbody>{linesOf(f.text).map((l, i) => <tr key={i} className={l.kind}><td>{l.before}</td><td>{l.after}</td><td><pre>{l.text || ' '}</pre></td></tr>)}</tbody></table>
          )}
          {f?.cut && <p>The rest of this file is not shown.</p>}
        </div>
      </div>
    </div>
  )
}
