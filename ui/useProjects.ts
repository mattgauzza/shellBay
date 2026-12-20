import { useEffect, useMemo, useRef, useState } from 'react'
import type { Hit, OutsideTerminal, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { closedOnes, grouped, whenHistory } from './store.ts'

/** A project with everything that happens in it. */
export type Place = {
  key: string; root: string; name: string
  sessions: Session[]
  /** Chats that are open in other terminals. */
  outside: RecentChat[]
  /** Other terminals that are open in its folder. */
  windows: OutsideTerminal[]
  /** Chats and commands from before, the latest first. */
  past: Hit[]
  at: number
}
/** How many past ones a project shows before "More". */
export const SHORT = 3
/** A few more are read than are shown, because some are open now. */
const EACH = 8, PROJECTS = 100, PAUSE_MS = 5000, LOOK_MS = 4000

const fromChat = (c: RecentChat): Hit => ({ agent: c.agent, chatId: c.chatId, title: c.title, cwd: c.cwd, project: c.project, root: c.projectRoot, asked: c.asked ?? '', began: c.at, at: c.at, turns: 1 })
const fromSession = (s: Session): Hit => ({ agent: s.agent, chatId: s.chatId ?? s.id, title: s.title, cwd: s.cwd, project: s.project, root: s.projectRoot, asked: s.asked || s.command, began: s.createdAt, at: s.closedAt ?? s.endedAt ?? s.createdAt, turns: 1 })

const AWAY = 'projects put away', SETTLES_MS = 30_000
/** When the person closed everything of a project, by its key. It stays down the list until something new happens in it. */
/** When each session and chat last did something else, kept so the list keeps its order when the window opens again. */
const SEEN = 'last activity', KEPT = 400
const readSeen = () => { try { return new Map<string, { what: string; at: number }>(JSON.parse(localStorage.getItem(SEEN) ?? '[]')) } catch { return new Map<string, { what: string; at: number }>() } }
const readAway = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(AWAY) ?? '{}') } catch { return {} } }

const rank = (s: Session) => (s.status === 'needs-you' ? 0 : s.status === 'working' ? 1 : 2)

/** The terminals outside shellBay. It only changes when one opens, closes or does something else. */
function useWindows(off: boolean) {
  const [all, setAll] = useState<OutsideTerminal[]>([])
  useEffect(() => {
    if (off) return
    let done = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const now = (await bay.outside().catch(() => null))?.filter((t) => t.window).map((t) => ({ ...t, load: null }))
        if (done) return
        if (now) setAll((was) => (JSON.stringify(was) === JSON.stringify(now) ? was : now))
      }
      timer = setTimeout(look, LOOK_MS)
    }
    void look()
    return () => { done = true; clearTimeout(timer) }
  }, [off])
  return all
}

/** The last few chats of each project, read again when something was added. */
function usePast(off: boolean) {
  const [past, setPast] = useState<Hit[] | null>(null)
  useEffect(() => {
    if (off) return
    let at = 0, later: ReturnType<typeof setTimeout> | undefined
    const load = () => { at = Date.now(); later = undefined; void bay.latest({ projects: PROJECTS, each: EACH }).then(setPast, () => setPast((p) => p ?? [])) }
    const soon = () => { later ??= setTimeout(load, Math.max(0, at + PAUSE_MS - Date.now())) }
    load()
    const stop = whenHistory((e) => { if (e.t === 'changed' || e.t === 'reading') soon() })
    return () => { stop(); clearTimeout(later) }
  }, [off])
  return past
}

/** Every project, the one something last happened in first. */
export function useProjects({ sessions, outside, recent, project, apart, shells, off }: { sessions: Session[]; outside: RecentChat[]; recent: RecentChat[] | null; project: string | null; /** Projects that have their own window. */ apart: string[]; /** Other terminals are listed too. */ shells: boolean; off: boolean }) {
  const past = usePast(off), windows = useWindows(off || !shells), seen = useRef(readSeen())
  const [away, setAway] = useState(readAway)
  const putAway = (root: string) => setAway((was) => { const now = Object.fromEntries([...Object.entries(was), [root.toLowerCase(), Date.now()] as const].sort((a, b) => b[1] - a[1]).slice(0, PROJECTS)); localStorage.setItem(AWAY, JSON.stringify(now)); return now })
  const places = useMemo(() => {
    const all = new Map<string, Place>()
    const of = (root: string, name: string) => { const key = root.toLowerCase(), p = all.get(key) ?? { key, root, name: name || 'Other folders', sessions: [], outside: [], windows: [], past: [], at: 0 }; all.set(key, p); return p }
    /** When it last did something else. What a busy one writes does not count, or projects would change places all the time. */
    const moved = (id: string, what: string, at: number) => { const was = seen.current.get(id); if (!was) seen.current.set(id, { what, at }); else if (was.what !== what) seen.current.set(id, { what, at: Date.now() }); return seen.current.get(id)!.at }
    const listed = new Set<string>()
    for (const g of grouped(sessions)) {
      const p = of(g.root, g.name)
      // what needs the person first, then what works, then the latest. The tabs keep their own order
      const when = new Map(g.sessions.map((s) => [s.id, s.movedAt || moved(s.id, `${s.status} ${s.asked}`, s.endedAt ?? s.createdAt)]))
      p.sessions = [...g.sessions].sort((a, b) => rank(a) - rank(b) || when.get(b.id)! - when.get(a.id)!)
      for (const s of g.sessions) { listed.add(s.id); if (s.chatId) listed.add(s.chatId); p.at = Math.max(p.at, when.get(s.id)!) }
    }
    for (const c of outside) { if (listed.has(c.chatId)) continue; listed.add(c.chatId); const p = of(c.projectRoot, c.project); p.outside.push(c); p.at = Math.max(p.at, moved(c.chatId, c.elsewhere ?? '', c.elsewhere === 'working' ? Date.now() : c.at)) }
    for (const t of windows) if (!(t.chat && listed.has(t.chat))) of(t.projectRoot, t.project).windows.push(t)
    const closed = new Map(closedOnes(sessions).map((s) => [s.chatId ?? s.id, seen.current.get(s.id)?.at ?? (s.movedAt || s.createdAt)]))
    for (const c of [...closedOnes(sessions).map(fromSession), ...(past ?? []), ...(recent ?? []).map(fromChat)]) {
      const p = of(c.root || c.cwd, c.project)
      if (listed.has(c.chatId)) { if (!p.sessions.length && !p.outside.length) p.at = Math.max(p.at, c.at); continue }
      listed.add(c.chatId)
      p.past.push(c)
      // closing something is not doing something in its project
      p.at = Math.max(p.at, closed.has(c.chatId) ? Math.min(c.at, closed.get(c.chatId)!) : c.at)
    }
    for (const p of all.values()) p.past.sort((a, b) => b.at - a.at)
    const sorted = [...all.values()].filter((p) => (project ? p.key === project : !apart.includes(p.key)) && (p.sessions.length || p.outside.length || p.windows.length || p.past.length)).sort((a, b) => b.at - a.at)
    const down = sorted.filter((p) => !p.sessions.length && p.at < (away[p.key] ?? 0) + SETTLES_MS && away[p.key]), up = sorted.filter((p) => !down.includes(p))
    // what needs the person stays on top, also when something happens in another project later
    const waits = (p: Place) => Number(p.sessions.some((s) => s.status === 'needs-you'))
    up.sort((a, b) => waits(b) - waits(a))
    // after everything that is open
    up.splice(up.findLastIndex((p) => p.sessions.length || p.outside.length || p.windows.length) + 1, 0, ...down)
    return up
  }, [sessions, outside, recent, past, windows, project, apart, away])
  useEffect(() => { const t = setTimeout(() => localStorage.setItem(SEEN, JSON.stringify([...seen.current].sort((a, b) => b[1].at - a[1].at).slice(0, KEPT))), 1000); return () => clearTimeout(t) }, [places])
  return { places, putAway, reading: !past || !recent }
}
