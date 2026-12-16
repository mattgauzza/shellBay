import { useState } from 'react'

/** The latest request, kept in view while the agent's output scrolls by. */
export function Asked({ text, working }: { text: string; working: boolean }) {
  const [all, setAll] = useState(false)
  return (
    <button className={`asked ${all ? 'all' : ''}`} aria-expanded={all} title={all ? 'Show less' : 'Show all of it'} onClick={() => setAll(!all)}>
      <span>{working ? 'Working on' : 'You asked'}</span><b>{text}</b>
    </button>
  )
}
