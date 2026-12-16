import { useEffect, useMemo, useRef, useState } from 'react'
import type { Elsewhere, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { whenHistory } from './store.ts'

const MOST = 10, REFRESH_MS = 60_000, LIVE_MS = 2500

/** The latest chats that are not in shellBay yet, with what they are doing in other terminals right now. */
export function useRecent(sessions: Session[], project: string | null, off: boolean) {
  const [chats, setChats] = useState<RecentChat[] | null>(null), [live, setLive] = useState<Elsewhere>({})
  const onNew = useRef((_ids: string[]) => {})
  useEffect(() => { if (chats) onNew.current(Object.keys(live).filter((id) => !chats.some((c) => c.chatId === id))) }, [live, chats])
  useEffect(() => {
    if (off) return
    let at = 0
    const load = () => {
      if (Date.now() - at < REFRESH_MS) return
      at = Date.now()
      void bay.recent().then(setChats, () => setChats([]))
    }
    const asked = new Set<string>()
    const look = () => { if (document.visibilityState === 'visible') void bay.elsewhere().then((now) => setLive((was) => (JSON.stringify(was) === JSON.stringify(now) ? was : now)), () => {}) }
    onNew.current = (ids) => {
      const fresh = ids.filter((id) => !asked.has(id))
      for (const id of fresh) asked.add(id) // once each: some are left out on purpose
      if (fresh.length) { at = 0; load() }
    }
    load()
    look()
    const timer = setInterval(look, LIVE_MS)
    window.addEventListener('focus', load)
    // once everything was read, it is known which chats scripts started
    const stop = whenHistory((e) => { if (e.t === 'reading' && !e.total) { at = 0; load() } })
    return () => { stop(); clearInterval(timer); window.removeEventListener('focus', load) }
  }, [])
  const left = (list: RecentChat[]) => { const here = new Set(sessions.map((s) => s.chatId)); return list.filter((c) => !here.has(c.chatId)) }
  const all = useMemo(() => chats && left(chats).filter((c) => !project || c.projectRoot.toLowerCase() === project).map((c) => ({ ...c, elsewhere: live[c.chatId] })), [chats, sessions, live])
  const recent = useMemo(() => all && all.filter((c) => !c.elsewhere).slice(0, MOST), [all]), outside = useMemo(() => all?.filter((c) => c.elsewhere) ?? [], [all])
  /** Reads them again now, for when something was just dragged in. */
  const refresh = async () => { const fresh = await bay.recent().catch(() => [] as RecentChat[]); setChats(fresh); return left(fresh) }
  return { recent, outside, refresh }
}
