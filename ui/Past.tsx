import { by } from './colors.ts'
import type { ReactNode } from 'react'
import type { Hit } from '../shared/bridge.ts'
import { agentName } from './store.ts'

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), older = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0)
export const timeOf = (at: number) => time.format(at)
export function dayName(at: number): string {
  const days = Math.round((midnight(Date.now()) - midnight(at)) / 86_400_000)
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : (new Date(at).getFullYear() === new Date().getFullYear() ? day : older).format(at)
}

/** The text with the searched words marked. */
export function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return text
  const parts = text.split(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi'))
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))
}

export type Opening = { /** Chats and sessions open now, by ID. */ openNow: Set<string>; opening: string | null; onOpen(c: Hit): void }
type Props = Opening & { c: Hit; words?: string[]; /** Small buttons at the end of the row. */ tools?: { name: string; sign: ReactNode; /** Null leaves its place empty, so rows line up. */ run: (() => void) | null }[]; /** Leaves out the time, where the list is not by time. */ timeless?: boolean }

/** One chat or command from the past. Clicking it goes on with it. */
export function Past({ c, words = [], tools = [], timeless, openNow, opening, onOpen }: Props) {
  const line = c.line && c.who !== 'title' ? c.line : c.asked, command = c.agent === 'command' || c.agent === 'shell'
  return (
    <div className="past-row">
      <button className={`past ${timeless ? 'timeless' : ''}`} title={c.cwd} onClick={() => onOpen(c)}>
        {!timeless && <time>{timeOf(c.at)}</time>}
        <b><Marked text={c.title || 'Untitled'} words={words} /></b>
        <span className="what"><i className={by(c.agent)}>{agentName(c)}</i> in {c.project || c.cwd}</span>
        <span className="go">{opening === c.chatId ? 'Opening' : openNow.has(c.chatId) ? 'Show' : command ? 'Run again' : 'Continue'}</span>
        {line && line !== c.title && <span className="line"><Marked text={line} words={words} /></span>}
      </button>
      {tools.map((t) => !t.run ? <span key={t.name} className="icon" /> : <button key={t.name} className="icon" aria-label={`${t.name}: ${c.title}`} title={t.name} onClick={t.run}>{t.sign}</button>)}
    </div>
  )
}
