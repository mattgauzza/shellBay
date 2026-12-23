// Messages that wait for an agent. They go out when it is ready, whichever page is on screen.
import { useSyncExternalStore } from 'react'
import type { Session } from '../shared/types.ts'
import type { Attached } from './attach.ts'
import { look, lookFar, say } from './say.ts'
import { shown } from './Terminal.tsx'
import { commandsOf } from './commands.ts'
import { agentName, current } from './store.ts'
import { partsOf } from './attach.ts'
import { named } from './suggest.ts'

/** A message to an agent that runs as an engine goes as data, with each file as its path. Claude and Codex read one sent while they work at their next step. */
export async function sayToEngine(s: Session, text: string, files: Attached[] = []): Promise<'queued' | 'stuck' | null> {
  const words = partsOf(text.replace(/\r\n?/g, '\n'), files, (p) => named(s.agent, p.replaceAll('\\', '/')), false).map((p) => ('text' in p ? p.text : '')).join('')
  const working = busyNow(s)
  try { await bay.say(s.id, words) } catch { return 'stuck' }
  return working ? 'queued' : null
}

/** "waiting" goes out when the agent is ready. A command is never in the chat itself, so it only says that it was sent. */
export type Sent = { text: string; at: number; state: 'waiting' | 'sent' | 'command'; /** What a command answered. */ printed?: string; /** In line behind what the agent does now. */ queued?: boolean; files?: Attached[]; /** Goes out while the agent works, instead of waiting until it is done. */ now?: boolean }
/** A message that could not go, to be put back in the box with why. */
export type Returned = { text: string; files: Attached[]; why: string }

/** The last messages shellBay typed into each agent's box, which the agent can put back there. */
const typedLately = new Map<string, string[]>()
const boxes = new Map<string, Sent[]>(), busy = new Set<string>(), returned = new Map<string, Returned[]>(), heard = new Set<() => void>()
let version = 0
const changed = () => { version++; heard.forEach((f) => f()) }
const subscribe = (f: () => void) => { heard.add(f); return () => void heard.delete(f) }
const NONE: Sent[] = []

export const sentOf = (id: string) => boxes.get(id) ?? NONE
export function setSent(id: string, f: Sent[] | ((l: Sent[]) => Sent[])) {
  const was = sentOf(id), now = typeof f === 'function' ? f(was) : f
  if (now === was) return
  if (now.length) boxes.set(id, now); else boxes.delete(id)
  changed()
}
/** The messages of one session, and whether one is being sent now. */
export function usePostbox(id: string) {
  useSyncExternalStore(subscribe, () => version)
  return { sent: sentOf(id), busy: busy.has(id), setSent: (f: Sent[] | ((l: Sent[]) => Sent[])) => setSent(id, f) }
}
/** What could not go for a session, which its chat puts back in its box. Taken once. */
export function takeReturned(id: string): Returned[] {
  const l = returned.get(id) ?? []
  if (l.length) { returned.delete(id); changed() }
  return l
}
export const hasReturned = (id: string) => (returned.get(id)?.length ?? 0) > 0
/** How many messages wait for each session, for the pages that are not the chat. */
export const waitingFor = (id: string) => sentOf(id).filter((m) => m.state === 'waiting').length
export function useWaiting(id: string) { useSyncExternalStore(subscribe, () => version); return sentOf(id).filter((m) => m.state === 'waiting') }

/** One of the agent's own commands, which its chat does not keep as a message. A skill or a path is not. */
export const isCommand = (s: Session, text: string) => { const m = /^\/([\w:-]+)(\s|$)/.exec(text.trim()); return !!m && Object.hasOwn(commandsOf(s.agent), m[1]) }
const busyNow = (s: Session) => s.endedAt === null && (s.status === 'working' || s.status === 'quiet')

async function send(s: Session, m: Sent) {
  busy.add(s.id); changed()
  try {
    const r = s.engine ? await sayToEngine(s, m.text, m.files) : await say(s, m.text, m.files, typedLately.get(s.id)), no = r === 'queued' ? null : r, queued = r === 'queued'
    if (!no) typedLately.set(s.id, [...(typedLately.get(s.id) ?? []), m.text].slice(-5))
    setSent(s.id, (l) => l.flatMap((x) => (x !== m ? x : no ? [] : { ...x, at: Date.now(), queued, state: isCommand(s, x.text) ? 'command' as const : 'sent' as const })))
    if (no) {
      const name = agentName(s)
      returned.set(s.id, [...(returned.get(s.id) ?? []), { text: m.text, files: m.files ?? [], why: no === 'asks' ? `${name} is asking something. Answer that first.` : no === 'typed' ? `${name}'s box already has text that was not sent: “${(look(s).box ?? '').replace(/\s+/g, ' ').slice(0, 120)}”. Clear it, then send yours again.` : 'It could not be sent. Look at the terminal, because part of it may be there.' }])
    }
  } finally { busy.delete(s.id); changed() }
}

// a few times a second, each session whose agent is ready gets its next message, whether it is on screen or not
let looking = false
/** Sessions seen ended, and when they were seen going again: until it has drawn its new screen, the old one still shows. */
const waking = new Map<string, number>()
const WAKE_MS = 1500
/** A session is being started again: what it showed before is not its screen yet. */
export const wakingUp = (id: string) => waking.set(id, 0)
/** Messages that waited together go out as one, a blank line between each, so the agent reads them in one turn. A command still goes alone. */
function together(s: Session, l: Sent[], first: Sent): Sent {
  const one = (x: Sent) => x.state === 'waiting' && !x.now && !isCommand(s, x.text)
  if (!one(first)) return first
  const all = l.filter(one)
  if (all.length < 2) return first
  const m: Sent = { ...first, text: all.map((x) => x.text.trim()).join('\n\n'), files: all.flatMap((x) => x.files ?? []) }
  setSent(s.id, (now) => now.flatMap((x) => (x === first ? [m] : all.includes(x) ? [] : [x])))
  return m
}
setInterval(async () => {
  const { sessions, link } = current()
  if (link === 'lost' || looking) return
  looking = true
  try {
    for (const [id, l] of boxes) {
      if (busy.has(id)) continue
      const s = sessions.find((x) => x.id === id)
      if (!s) continue
      if (s.endedAt !== null) { waking.set(id, 0); continue }
      if (waking.has(id)) { const t = waking.get(id)!; if (!t) { waking.set(id, Date.now()); continue } if (Date.now() - t < WAKE_MS) continue; waking.delete(id) }
      const first = l.find((x) => x.state === 'waiting')
      if (!first || (!first.now && busyNow(s))) continue
      const m = together(s, l, first)
      if (s.engine) { void send(s, m); continue }
      // the keeper has the screen of a session this window does not show
      if (shown?.session.id !== id) await lookFar(id)
      if (look(s).box !== null) void send(s, m)
    }
  } finally { looking = false }
}, 300)
