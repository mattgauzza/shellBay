import { useEffect, useRef, type KeyboardEvent } from 'react'
import type { Session } from '../shared/types.ts'
import { agentName } from './store.ts'

const KEYS: Record<string, string> = { ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D', Enter: '\r', Escape: '\x1b', Tab: '\t', Backspace: '\x7f', PageUp: '\x1b[5~', PageDown: '\x1b[6~' }
/** Something an agent shows instead of its box, such as its usage or settings. Keys go to the agent. */
export function AgentPage({ session: s, text, onTerminal }: { session: Session; text: string; onTerminal(): void }) {
  const box = useRef<HTMLPreElement>(null), press = (k: string) => { bay.write(s.id, k); box.current?.focus() }
  useEffect(() => { box.current?.focus({ preventScroll: true }) }, [])
  const keys = (e: KeyboardEvent) => {
    const k = e.ctrlKey || e.altKey || e.metaKey ? null : KEYS[e.key] ?? (e.key.length === 1 ? e.key : null)
    if (k) { e.preventDefault(); e.stopPropagation(); press(k) }
  }
  return (
    <section className="agent-page" aria-label={`${agentName(s)} shows`}>
      <pre ref={box} tabIndex={0} onKeyDown={keys} onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t) { e.preventDefault(); press(`\x1b[200~${t.replace(/\r?\n/g, '\r')}\x1b[201~`) } }}>{text}</pre>
      <footer>
        <button onClick={() => press('\x1b')}>Close</button>
        {/←\/→/.test(text) && <><button aria-label="Previous tab" title="Previous tab" onClick={() => press('\x1b[D')}>‹</button><button aria-label="Next tab" title="Next tab" onClick={() => press('\x1b[C')}>›</button></>}
        <span>Arrow keys, Enter and Ctrl+V work here</span><button className="link" onClick={onTerminal}>Open the terminal</button>
      </footer>
    </section>
  )
}
