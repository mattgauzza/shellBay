// Ideas: messages for one chat, built in its side panel to send later, with pictures, quotes and files as in the message box.
// One can go now, or be queued: the queued ones go one at a time, each when the agent is free, in the order they were queued.
// They are kept in this window's storage until they are sent, so a restart does not lose them.
import { useEffect, useSyncExternalStore } from 'react'
import type { Session } from '../shared/types.ts'
import { attachQuote, type Attached } from './attach.ts'
import { sayToEngine } from './postbox.ts'

export type Idea = { id: string; text: string; files: Attached[]; /** When it was queued, for the order; null when it is not. */ queued: number | null }

const KEY = 'ideas', SAVE_MS = 300
/** How long a chat that was handed an idea is left alone, at most, when it never shows that it took it. */
const TAKES_MS = 30_000
const all = new Map<string, Idea[]>((() => { try { return Object.entries(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Idea[]>) } catch { return [] } })())
const heard = new Set<() => void>()
let version = 0, saving: ReturnType<typeof setTimeout> | undefined
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...all].filter(([, l]) => l.length)))) } catch { /* full: kept for this time */ } }
const changed = () => { version++; heard.forEach((f) => f()); clearTimeout(saving); saving = setTimeout(save, SAVE_MS) }
addEventListener('beforeunload', save)
const set = (id: string, l: Idea[]) => { all.set(id, l); changed() }
const of = (id: string) => all.get(id) ?? []

export function useIdeas(id: string): Idea[] {
  useSyncExternalStore((f) => { heard.add(f); return () => void heard.delete(f) }, () => version)
  return of(id)
}
export const ideaCount = (id: string) => of(id).length
export function addIdea(id: string): string { const idea: Idea = { id: crypto.randomUUID(), text: '', files: [], queued: null }; set(id, [...of(id), idea]); typedIn(id, idea.id); return idea.id }
export const changeIdea = (id: string, idea: string, to: Partial<Idea>) => set(id, of(id).map((x) => (x.id === idea ? { ...x, ...to } : x)))
export const removeIdea = (id: string, idea: string) => set(id, of(id).filter((x) => x.id !== idea))
export const queueIdea = (id: string, idea: string, on: boolean) => changeIdea(id, idea, { queued: on ? Date.now() : null })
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

// where a quote from the chat goes: the box, or the idea typed in last
let last: { chat: string; idea: string | null } | null = null
export const typedIn = (chat: string, idea: string | null) => { last = { chat, idea } }
/** Puts a quote in the idea typed in last, when that is where Matt typed last in this chat. False when it goes to the box. */
export function quoteToIdea(chat: string, text: string): boolean {
  const idea = last?.chat === chat && last.idea ? of(chat).find((x) => x.id === last!.idea) : undefined
  if (!idea) return false
  const q = attachQuote(text, idea.files)
  changeIdea(chat, idea.id, { text: `${idea.text}${idea.text && !/\s$/.test(idea.text) ? ' ' : ''}${q.tag} `, files: [...idea.files, q] })
  return true
}

/** Sends one now, as a message typed in the box would go. It leaves the list, and comes back if it could not go. */
export async function sendIdea(s: Session, idea: Idea): Promise<boolean> {
  removeIdea(s.id, idea.id)
  const r = await sayToEngine(s, idea.text.trim(), idea.files.filter((f) => idea.text.includes(f.tag)))
  if (r === 'stuck') { set(s.id, [{ ...idea, queued: null }, ...of(s.id)]); return false }
  return true
}

// a chat handed an idea, and how it looked then, until it shows it took it
const handed = new Map<string, { moved: number | undefined; at: number }>()
const free = (s: Session) => s.engine && s.endedAt === null && (s.status === 'done' || s.status === 'idle' || s.status === 'asleep')
/** Sends the next queued idea of each chat that is free: not working, and not asking anything. Chats not on screen too. */
export function useIdeaQueue(sessions: Session[]) {
  const v = useSyncExternalStore((f) => { heard.add(f); return () => void heard.delete(f) }, () => version)
  useEffect(() => {
    for (const s of sessions) {
      const next = of(s.id).filter((x) => x.queued !== null).sort((a, b) => a.queued! - b.queued!)[0]
      const h = handed.get(s.id)
      if (h && h.moved === s.movedAt && Date.now() - h.at < TAKES_MS) continue
      handed.delete(s.id)
      if (!next || !free(s)) continue
      handed.set(s.id, { moved: s.movedAt, at: Date.now() })
      void sendIdea(s, next)
    }
  }, [sessions, v])
}
