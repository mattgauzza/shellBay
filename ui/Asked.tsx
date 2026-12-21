import { useState } from 'react'
import { setSent, useWaiting } from './postbox.ts'

/** The latest request, kept in view while the agent's output scrolls by. */
export function Asked({ text, working }: { text: string; working: boolean }) {
  const [all, setAll] = useState(false)
  return (
    <button className={`asked ${all ? 'all' : ''}`} aria-expanded={all} title={all ? 'Show less' : 'Show all of it'} onClick={() => setAll(!all)}>
      <span>{working ? 'Working on' : 'You said'}</span><b>{text}</b>
    </button>
  )
}

/** Messages that wait for the agent, shown on the terminal too, where the chat is not in view. */
export function Waiting({ id, name, onChat }: { id: string; name: string; onChat(): void }) {
  const l = useWaiting(id)
  if (!l.length) return null
  const first = l[0]
  return (
    <div className="waiting-strip" role="status">
      <span>{l.length === 1 ? `Waits to go to ${name}` : `${l.length} messages wait to go to ${name}`}</span>
      <b title={first.text}>{first.text || 'A picture'}</b>
      <em>{first.now ? `Goes when ${name} finishes its current step` : `Goes when ${name} is done working`}</em>
      {!first.now && <button className="link" title={`Give it to ${name} as soon as its current step is done`} onClick={() => setSent(id, (x) => x.map((m) => (m === first ? { ...m, now: true } : m)))}>Send now</button>}
      <button className="link" title="Change it in the chat" onClick={onChat}>Open in chat</button>
      <button className="link" title="Do not send it" onClick={() => setSent(id, (x) => x.filter((m) => m !== first))}>Remove</button>
    </div>
  )
}
