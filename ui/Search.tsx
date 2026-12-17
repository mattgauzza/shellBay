import { useEffect, useRef, useState } from 'react'
import type { Hit, OutsideTerminal, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Marked } from './Past.tsx'
import { ago, ELSEWHERE } from './Sidebar.tsx'
import { by } from './colors.ts'
import { agentName, statusText, whatRuns } from './store.ts'
import { useHistory } from './useHistory.ts'
import { titleOf } from './useOutside.ts'
import { SHORT, type Place } from './useProjects.ts'

export type Command = { name: string; keys?: string; run(): void }
type Row = { key: string; agent?: string | null; title: string; detail: string; also: string; state: string; tone?: string; /** What is in front: a session's state, or nothing for what is over. */ dot?: string; /** The line that matched, in a past chat. */ line?: string; more?: boolean; run(): void }
type Part = { key: string; name: string; root: string; rows: Row[]; at: number; /** More than what was said in it matches. */ named: boolean }
type Props = {
  hidden: boolean; places: Place[]; commands: Command[]
  /** Where the words can be asked instead. */
  sites: readonly (readonly [string, string])[]; onAsk(site: string, text: string): void
  onPick(id: string): void; onWatch(c: RecentChat): void; onShow(t: OutsideTerminal): void; onOpen(c: Hit): void
  onMore(root: string): void; onProject(root: string): void; onClose(): void
}
const MOST = 8, EVERYTHING = { agent: null, auto: false }

/** Every project with what runs and ran in it. Typing finds sessions, past chats, what was said in them, and things to do. */
export function Search({ hidden, places, commands, sites, onAsk, onPick, onWatch, onShow, onOpen, onMore, onProject, onClose }: Props) {
  const [text, setText] = useState(''), /** The row that is picked, wherever it moves to. Null for the first one. */ [at, setAt] = useState<string | null>(null), box = useRef<HTMLInputElement>(null)
  // what was typed stays, and typing replaces it
  useEffect(() => { if (!hidden) { box.current?.focus(); box.current?.select() } }, [hidden])
  const { rows: said } = useHistory(text, EVERYTHING, text.trim().length < 2)
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), fits = (...t: string[]) => { const all = t.join(' ').toLowerCase(); return words.every((w) => all.includes(w)) }
  const session = (s: Session): Row => ({ key: s.id, agent: s.remote ? null : s.agent, title: s.title, detail: whatRuns(s), also: `${s.cwd} ${s.asked ?? ''}`, state: statusText(s), tone: s.status, dot: s.status, run: () => onPick(s.id) })
  const other = (c: RecentChat): Row => ({ key: c.chatId, agent: c.agent, title: c.title, detail: `${agentName(c)}, in another terminal`, also: `${c.cwd} ${c.asked}`, state: ELSEWHERE[c.elsewhere ?? 'open'], tone: c.elsewhere, dot: c.elsewhere === 'working' ? 'working' : 'idle', run: () => onWatch(c) })
  const shell = (t: OutsideTerminal): Row => ({ key: `window ${t.pid}`, agent: t.agent, title: t.runs || titleOf(t), detail: `${t.agent ? agentName({ agent: t.agent }) : t.name}, in another terminal`, also: t.folder ?? '', state: 'Show its window', dot: t.runs ? 'running' : 'idle', run: () => onShow(t) })
  const past = (c: Hit): Row => ({ key: c.chatId, agent: c.agent, title: c.title || 'Untitled', detail: agentName(c), also: `${c.cwd} ${c.asked}`, state: ago(c.at), run: () => onOpen(c), ...(words.length && c.line && c.who !== 'title' && { line: c.line }) })

  const parts = new Map<string, Part>()
  for (const p of places) {
    const open = [...p.sessions.map(session), ...p.outside.map(other), ...p.windows.map(shell)], was = p.past.map(past)
    const rows = words.length ? [...open, ...was].filter((r) => fits(p.name, r.title, r.detail, r.also)).slice(0, MOST) : [...open, ...was.slice(0, SHORT)]
    if (rows.length) parts.set(p.key, { key: p.key, name: p.name, root: p.root, rows, at: p.at, named: true })
  }
  const listed = new Set([...places.flatMap((p) => [...p.sessions.flatMap((s) => [s.id, s.chatId]), ...p.outside.map((c) => c.chatId)]), ...[...parts.values()].flatMap((p) => p.rows.map((r) => r.key))])
  if (words.length) for (const c of said ?? []) {
    if (listed.has(c.chatId)) continue
    const root = c.root || c.cwd, key = root.toLowerCase(), p = parts.get(key) ?? { key, name: c.project || c.cwd, root, rows: [], at: c.at, named: false }
    if (p.rows.length < MOST) p.rows.push(past(c))
    parts.set(key, p)
  }
  const sorted = [...parts.values()].sort((a, b) => Number(b.named) - Number(a.named) || b.at - a.at)
  // only what is in History has more there
  for (const p of sorted) if (p.root && !p.root.startsWith('ssh://') && (words.length || (places.find((x) => x.key === p.key)?.past.length ?? 0) > SHORT)) p.rows.push({ key: `more ${p.key}`, title: 'More', detail: '', also: '', state: '', more: true, run: () => onMore(p.root) })
  const todo = words.length ? commands.filter((c) => fits(c.name)) : []
  if (todo.length) sorted.splice(sorted.filter((p) => p.named).length, 0, { key: 'actions', name: 'Actions', root: '', at: 0, named: true, rows: todo.map((c) => ({ key: c.name, title: c.name, detail: '', also: '', state: c.keys ?? '', run: c.run })) })

  if (sites.length && words.length > 1) sorted.push({ key: 'ask', name: 'Quick ask', root: '', at: 0, named: false, rows: sites.map(([site, name]) => ({ key: `ask ${site}`, title: `Ask ${name}`, detail: text.trim(), also: '', state: '', run: () => onAsk(site, text.trim()) })) })

  const rows = sorted.flatMap((p) => p.rows), picked = Math.max(0, rows.findIndex((r) => r.key === at))
  // only a key moves the list. The mouse picks what is already in view, and the page is drawn again whenever a session changes
  const list = useRef<HTMLDivElement>(null), [keyed, setKeyed] = useState(0)
  useEffect(() => { if (keyed) list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [keyed])
  let n = -1
  return (
    <div className="search" role="search" hidden={hidden}>
      <input
        ref={box} role="combobox" aria-expanded aria-controls="found" aria-activedescendant={rows[picked] && `found-${picked}`} aria-label="Search projects, sessions and everything said"
        placeholder="Search projects, sessions and everything said" spellCheck={false} value={text} onChange={(e) => { setText(e.target.value); setAt(null); list.current?.scrollTo(0, 0) }}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
          if (step && rows.length) { e.preventDefault(); setAt(rows[(picked + step + rows.length) % rows.length].key); setKeyed((k) => k + 1) }
          if (e.key === 'Escape') { e.preventDefault(); if (text) setText(''); else onClose() }
          if (e.key === 'Enter') { e.preventDefault(); rows[picked]?.run() }
        }}
      />
      <div id="found" ref={list} role="listbox" aria-label="Results">
        {sorted.map((p) => (
          <div key={p.key} role="group" aria-label={p.name} className="part">
            <h3>{p.root ? <button tabIndex={-1} onClick={() => onProject(p.root)}>{p.name}</button> : p.name}<span>{p.root}</span></h3>
            {p.rows.map((r) => {
              const i = ++n
              return (
                <div key={r.key} id={`found-${i}`} role="option" aria-selected={i === picked} className={r.more ? 'further' : r.line ? 'said' : ''} onMouseMove={() => setAt(r.key)} onClick={r.run}>
                  <i className={r.dot ? `dot ${r.dot}` : ''} /><b>{r.title}</b>{r.detail && <span className={by(r.agent)}>{r.detail}</span>}{r.state && <em className={r.tone}>{r.state}</em>}{r.line && <small><Marked text={r.line} words={words} /></small>}
                </div>
              )
            })}
          </div>
        ))}
        {!rows.length && <p>{words.length ? `Nothing matches “${text}”` : 'Nothing here yet. Projects appear as you use them.'}</p>}
      </div>
    </div>
  )
}
