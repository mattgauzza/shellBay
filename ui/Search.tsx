import { useEffect, useRef, useState } from 'react'
import type { Hit, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Marked } from './Past.tsx'
import { useHistory } from './useHistory.ts'
import { agentName, closedOnes, grouped, statusText } from './store.ts'

export type Command = { name: string; keys?: string; run(): void }
type Row = { key: string; group: string; title: string; detail: string; also: string; /** The line that matched, in a past chat. */ line?: string; status?: Session['status']; run(): void }
type Props = { hidden: boolean; sessions: Session[]; recent: RecentChat[]; onResume(c: RecentChat): void; commands: Command[]; onPick(id: string): void; onReopen(s: Session): void; onOpen(c: Hit): void; onClose(): void }

const MOST = 60, EVERYTHING = { agent: null, auto: false }

/** Finds a session, a past chat or something to do. */
export function Search({ hidden, sessions, recent, onResume, commands, onPick, onReopen, onOpen, onClose }: Props) {
  const [text, setText] = useState(''), [at, setAt] = useState(0), box = useRef<HTMLInputElement>(null)
  // what was typed stays, and typing replaces it
  useEffect(() => { if (!hidden) { box.current?.focus(); box.current?.select() } }, [hidden])
  const all: Row[] = [
    ...grouped(sessions).flatMap((g) => g.sessions).map((s) => ({ key: s.id, group: 'Open', title: s.title, detail: `${agentName(s)} in ${s.project}, ${statusText(s).toLowerCase()}`, also: s.cwd, status: s.status, run: () => onPick(s.id) })),
    ...closedOnes(sessions).map((s) => ({ key: s.id, group: 'Closed', title: s.title, detail: `${agentName(s)} in ${s.project}`, also: s.cwd, run: () => onReopen(s) })),
    ...recent.map((c) => ({ key: c.chatId, group: 'Recent chats', title: c.title, detail: `${agentName(c)} in ${c.project}`, also: c.cwd, run: () => onResume(c) })),
    ...commands.map((c) => ({ key: c.name, group: 'Actions', title: c.name, detail: c.keys ?? '', also: '', run: c.run }))
  ]
  const { rows: past } = useHistory(text, EVERYTHING, text.trim().length < 2)
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  const rows = all.filter((r) => { const t = `${r.title} ${r.detail} ${r.also}`.toLowerCase(); return words.every((w) => t.includes(w)) }).slice(0, MOST)
  const listed = new Set([...rows.map((r) => r.key), ...sessions.filter((s) => s.open).flatMap((s) => [s.id, s.chatId])])
  if (words.length) rows.push(...(past ?? []).filter((c) => !listed.has(c.chatId)).slice(0, MOST).map((c) => ({ key: c.chatId, group: 'Said in a chat', title: c.title, detail: `${agentName(c)} in ${c.project}`, also: '', line: c.who === 'title' ? c.asked : c.line, run: () => onOpen(c) })))
  const picked = Math.min(at, rows.length - 1)
  const go = (r?: Row) => { if (r) r.run() }
  return (
    <div className="search" role="search" hidden={hidden}>
      <input
        ref={box} role="combobox" aria-expanded aria-controls="found" aria-activedescendant={rows[picked] && `found-${picked}`} aria-label="Search sessions and actions"
        placeholder="Search sessions and actions" spellCheck={false} value={text} onChange={(e) => { setText(e.target.value); setAt(0) }}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
          if (step && rows.length) { e.preventDefault(); setAt((picked + step + rows.length) % rows.length) }
          if (e.key === 'Escape') { e.preventDefault(); if (text) setText(''); else onClose() }
          if (e.key === 'Enter') { e.preventDefault(); go(rows[picked]) }
        }}
      />
      <div id="found" role="listbox" aria-label="Results">
        {rows.map((r, i) => (
          <div key={r.key} role="presentation">
            {rows[i - 1]?.group !== r.group && <h3>{r.group}</h3>}
            <div id={`found-${i}`} role="option" aria-selected={i === picked} className={r.line ? 'said' : ''} ref={(el) => { if (i === picked && !hidden) el?.scrollIntoView({ block: 'nearest' }) }} onMouseMove={() => setAt(i)} onClick={() => go(r)}>
              {r.status && <i className={`dot ${r.status}`} />}<b>{r.title}</b><span>{r.detail}</span>{r.line && <small><Marked text={r.line} words={words} /></small>}
            </div>
          </div>
        ))}
        {!rows.length && <p>Nothing matches “{text}”</p>}
      </div>
    </div>
  )
}
