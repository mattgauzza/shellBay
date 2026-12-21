import { useMemo, useState } from 'react'
import type { Said } from '../shared/bridge.ts'

/** A quoted text, an option, a variable, what joins commands, a number, or a word. */
const PIECE = /"(?:\\.|`.|[^"\\`])*"|'[^']*'|\$\{[^}]*\}|\$[\w:?]+|&&|\|\||\d?>&\d|\d?>>?|[|;&<(){}]|\n|\s+|[^\s"'$|;&<>(){}]+|./g
const BEFORE = /^(?:&&|\|\||[|;&({\n]|do|then|else|sudo|time)$/

/** A command with its parts in color. Read from its text alone, so something unusual only has less color. */
export function Command({ text }: { text: string }) {
  const parts = useMemo(() => {
    let first = true
    return (text.slice(0, 8000).match(PIECE) ?? []).map((t, i) => {
      if (/^\s+$/.test(t) && t !== '\n') return t
      const kind = /^["']/.test(t) ? 'str' : /^\$/.test(t) ? 'var' : BEFORE.test(t) || /^(?:\d?>|[<)}])/.test(t) ? 'op' : first && !/^\w+=/.test(t) ? 'cmd' : /^--?[a-z\d]/i.test(t) ? 'opt' : /^\d+(?:\.\d+)?$/.test(t) ? 'num' : ''
      first = BEFORE.test(t) || (first && /^\w+=/.test(t))
      return kind ? <span key={i} className={kind}>{t}</span> : t
    })
  }, [text])
  return <>{parts}{text.length > 8000 && ' …'}</>
}

/** Codex writes a small script around its commands. These are the commands in it. */
function commandsIn(text: string): string[] {
  if (!/tools\.\w*exec_command/.test(text)) return [text]
  const found = [...text.matchAll(/\bcmd:\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/g)].map((m) => (m[1] ?? m[2] ?? m[3]).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1'))
  return found.length ? found : [text]
}

/** What a command printed. A long one is cut, and the rest can be asked for. */
function Out({ said, onAll }: { said: Said; onAll?(id: string): Promise<string | null> }) {
  const [all, setAll] = useState<string | null>(null), [busy, setBusy] = useState(false), cut = (said as { cut?: string }).cut
  return <>
    <pre className="out-text">{all ?? said.printed}</pre>
    {cut && onAll && all === null && <button className="link" disabled={busy} onClick={() => { setBusy(true); onAll(cut).then((t) => setAll(t ?? said.printed ?? ''), () => setBusy(false)) }}>{busy ? 'Getting all of it' : 'Show all of it'}</button>}
  </>
}

/** Commands and files between two messages, as one line that opens. */
export function Steps({ steps, onFile, onAll }: { steps: Said[]; onFile?(name: string): void; onAll?(id: string): Promise<string | null> }) {
  const ran = steps.filter((s) => s.who === 'ran'), files = [...new Set(steps.filter((s) => s.who === 'file').map((s) => s.text))], count = ran.reduce((n, s) => n + commandsIn(s.text).length, 0)
  const label = steps.length === 1 && ran[0]?.about ? ran[0].about : [count && `ran ${count} ${count === 1 ? 'command' : 'commands'}`, files.length && `used ${files.length} ${files.length === 1 ? 'file' : 'files'}`].filter(Boolean).join(', ')
  return (
    <details className="steps"><summary>{label[0].toUpperCase() + label.slice(1)}</summary>
      {ran.map((s, i) => (
        <figure key={i}>
          {(s.tool || (s.about && steps.length > 1)) && <figcaption><b>{s.tool || 'Command'}</b>{steps.length > 1 && s.about}</figcaption>}
          {commandsIn(s.text).map((c, n) => <pre key={n} className="ran"><i aria-hidden>{s.tool === 'PowerShell' ? '>' : '$'}</i><code><Command text={c} /></code></pre>)}
          {s.printed && <Out said={s} onAll={onAll} />}
        </figure>
      ))}
      {files.length > 0 && <ul>{files.map((f) => <li key={f}>{onFile ? <button className="link" title={`Open ${f}`} onClick={() => onFile(f)}>{f}</button> : f}</li>)}</ul>}
    </details>
  )
}
