import { useState } from 'react'
import type { Session } from '../shared/types.ts'
import { isAgent } from './store.ts'

const EACH = 'as chat', ALL = 'agents as chat', KEPT = 300
/** Whether agents open as a chat. With a value it is changed. */
export function allAsChat(on?: boolean): boolean {
  if (on !== undefined) localStorage.setItem(ALL, on ? '1' : '0')
  return localStorage.getItem(ALL) === '1'
}
const read = (): [string, boolean][] => { try { const l = JSON.parse(localStorage.getItem(EACH) ?? '[]'); return Array.isArray(l) ? l : [] } catch { return [] } }

/** Which sessions are shown as a chat and which as a terminal. What was chosen for one stays. */
export function useAsChat() {
  const [list, setList] = useState(read)
  const can = (s: Session | null): s is Session => !!s && isAgent(s) && !!s.chatId
  const is = (s: Session | null) => can(s) && (list.find((x) => x[0] === s.id)?.[1] ?? allAsChat())
  const set = (s: Session, on: boolean) => { const next = [[s.id, on] as [string, boolean], ...read().filter((x) => x[0] !== s.id)].slice(0, KEPT); localStorage.setItem(EACH, JSON.stringify(next)); setList(next) }
  return { can, is, set }
}
