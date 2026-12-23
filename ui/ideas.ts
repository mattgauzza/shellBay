// Ideas: messages for one chat, built in its side panel to send later, with pictures, quotes and files as in the message box.
// One can go now, or be queued: the queued ones go one at a time, each when the agent is free, in the order they were queued.
// Each chat's ideas are kept in storage under its own key as soon as they change, so a restart loses nothing, and every window sees them.
import { useEffect, useSyncExternalStore } from 'react'
import type { Session } from '../shared/types.ts'
import { attachQuote, type Attached } from './attach.ts'
import { sayToEngine } from './postbox.ts'

export type Idea = {
  id: string; text: string; files: Attached[]
  /** When it was queued, for the order; null when it is not. */ queued: number | null
  /** Why it came back unsent. */ wrong?: string
}

const KEY = 'idea:'
/** How long a chat that was handed an idea is left alone, at most, when it never shows that it took it. */
const TAKES_MS = 30_000
const all = new Map<string, Idea[]>(), heard = new Set<() => void>()
let version = 0
const read = (id: string): Idea[] => { try { return JSON.parse(localStorage.getItem(KEY + id) ?? '[]') as Idea[] } catch { return [] } }
const changed = () => { version++; heard.forEach((f) => f()) }
const set = (id: string, l: Idea[]) => {
  all.set(id, l)
  try { if (l.length) localStorage.setItem(KEY + id, JSON.stringify(l)); else localStorage.removeItem(KEY + id) } catch { /* full: kept while this window is open */ }
  changed()
}
const of = (id: string) => { let l = all.get(id); if (!l) { l = read(id); all.set(id, l) } return l }
// what another window changes shows here too
addEventListener('storage', (e) => { if (e.key?.startsWith(KEY)) { all.set(e.key.slice(KEY.length), e.newValue ? read(e.key.slice(KEY.length)) : []); changed() } })
// the first version kept every chat's ideas under one key
try { const old = localStorage.getItem('ideas'); if (old) { for (const [id, l] of Object.entries(JSON.parse(old) as Record<string, Idea[]>)) if (l.length && !localStorage.getItem(KEY + id)) set(id, l); localStorage.removeItem('ideas') } } catch { /* nothing to move */ }

const useVersion = () => useSyncExternalStore((f) => { heard.add(f); return () => void heard.delete(f) }, () => version)
export function useIdeas(id: string): Idea[] { useVersion(); return of(id) }
export function addIdea(id: string): string { const idea: Idea = { id: crypto.randomUUID(), text: '', files: [], queued: null }; set(id, [...of(id), idea]); typedIn(id, idea.id); return idea.id }
export const changeIdea = (id: string, idea: string, to: Partial<Idea>) => set(id, of(id).map((x) => (x.id === idea ? { ...x, ...to } : x)))
export const removeIdea = (id: string, idea: string) => set(id, of(id).filter((x) => x.id !== idea))
export const queueIdea = (id: string, idea: string, on: boolean) => changeIdea(id, idea, { queued: on ? Date.now() : null, wrong: undefined })
/** Moves one to where another is. */
export function moveIdea(id: string, idea: string, to: string) {
  const l = of(id), from = l.findIndex((x) => x.id === idea), at = l.findIndex((x) => x.id === to)
  if (from < 0 || at < 0 || from === at) return
  const next = [...l]; next.splice(at, 0, next.splice(from, 1)[0]); set(id, next)
}
/** Its place in the queue: 0 goes next. Null when it is not queued. */
export function queuePlace(list: Idea[], idea: Idea): number | null {
  return idea.queued === null ? null : list.filter((x) => x.queued !== null).sort((a, b) => a.queued! - b.queued!).indexOf(idea)
}

// where a quote from the chat goes: the box, or the idea typed in last while it is on screen
let last: { chat: string; idea: string | null } | null = null
export const typedIn = (chat: string, idea: string | null) => { last = { chat, idea } }
/** An idea is off screen: quotes go to the box again. */
export const leftIdea = (idea: string) => { if (last?.idea === idea) last = null }
/** Puts a quote in the idea typed in last, when that is where Matt typed last in this chat. False when it goes to the box. */
export function quoteToIdea(chat: string, text: string): boolean {
  const idea = last?.chat === chat && last.idea ? of(chat).find((x) => x.id === last!.idea) : undefined
  if (!idea) return false
  const q = attachQuote(text, idea.files)
  changeIdea(chat, idea.id, { text: `${idea.text}${idea.text && !/\s$/.test(idea.text) ? ' ' : ''}${q.tag} `, files: [...idea.files, q] })
  return true
}

// a chat handed an idea, until it has finished the turn that answers it
const handed = new Map<string, { at: number; turns: number; asked: string | undefined; took: boolean }>()
/** Sends one now, as a message typed in the box would go. It leaves the list, and comes back if it could not go. False when it did not go, or another window sent it first. */
export async function sendIdea(s: Session, idea: Idea): Promise<boolean> {
  // what is stored is what every window sees: one that is gone from there went from another window
  if (!read(s.id).some((x) => x.id === idea.id)) { all.set(s.id, read(s.id)); changed(); return false }
  removeIdea(s.id, idea.id)
  handed.set(s.id, { at: Date.now(), turns: s.turns ?? 0, asked: s.asked, took: false }); setTimeout(changed, TAKES_MS)
  const r = await sayToEngine(s, idea.text.trim(), idea.files.filter((f) => idea.text.includes(f.tag)))
  if (r !== 'stuck') return true
  handed.delete(s.id)
  set(s.id, [{ ...idea, queued: null, wrong: 'It could not be sent, so it is back here. Send it again when the chat is open.' }, ...of(s.id)])
  return false
}

const free = (s: Session) => s.engine && s.endedAt === null && (s.status === 'done' || s.status === 'idle' || s.status === 'asleep')
/** Sends the next queued idea of each chat that is free: not working, and not asking anything. Chats not on screen too. Runs in one window. */
export function useIdeaQueue(sessions: Session[]) {
  const v = useVersion()
  useEffect(() => {
    for (const s of sessions) {
      const h = handed.get(s.id)
      if (h) {
        // the next goes once the turn that answers the last one is over. A chat that never showed it took that one is not waited for long
        if ((s.turns ?? 0) <= h.turns) {
          h.took ||= !free(s) || s.asked !== h.asked
          if (h.took || Date.now() - h.at < TAKES_MS) continue
        }
        handed.delete(s.id)
      }
      const next = of(s.id).filter((x) => x.queued !== null).sort((a, b) => a.queued! - b.queued!)[0]
      if (next && free(s)) void sendIdea(s, next)
    }
  }, [sessions, v])
  // ideas for chats that are gone are let go
  useEffect(() => {
    if (!sessions.length) return
    const here = new Set(sessions.map((s) => s.id))
    for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith(KEY) && !here.has(k.slice(KEY.length))) { localStorage.removeItem(k); all.delete(k.slice(KEY.length)) } }
  }, [sessions.length > 0])
}
