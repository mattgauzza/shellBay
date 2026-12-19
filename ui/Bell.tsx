import { useEffect, useRef, useState } from 'react'
import type { AgentUpdate, RecentChat } from '../shared/bridge.ts'
import { nameOf, outdated } from './agentUpdates.ts'
import type { Session } from '../shared/types.ts'

type News = { key: string; /** The session, or a chat in another terminal. */ id: string; outside?: boolean; title: string; project: string; text: string; needs: boolean; at: number; unread: boolean }
const KEPT = 50, NAME = 'news', TOLD = 'news-version', UPDATE = 'update', AGENTS_TOLD = 'news-agents'
/** A notification about a newer version of an agent. */
export const isAgentNews = (id: string) => id.startsWith('agent:')
const read = (): News[] => { try { const l = JSON.parse(localStorage.getItem(NAME) ?? '[]'); return Array.isArray(l) ? l : [] } catch { return [] } }
const ago = (at: number) => { const m = Math.floor((Date.now() - at) / 60_000); return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d` }

/** What happened while the person was looking at something else: who asked, who finished, and what ended with an error. */
export function useNews(sessions: Session[], outside: RecentChat[], seen: string | null, running: string, version: string | undefined, agents: AgentUpdate[]) {
  const [list, setList] = useState(read), before = useRef<Map<string, string> | null>(null), chats = useRef(new Map<string, string>())
  useEffect(() => { localStorage.setItem(NAME, JSON.stringify(list)) }, [list])
  const add = (n: Omit<News, 'key' | 'at' | 'unread'>, unread: boolean) => setList((l) => [{ ...n, at: Date.now(), key: `${n.id} ${Date.now()}`, unread }, ...l.filter((x) => x.id !== n.id)].slice(0, KEPT))
  useEffect(() => {
    if (!sessions.length && !before.current) return
    const was = before.current, now = new Map(sessions.map((s) => [s.id, s.status]))
    before.current = now
    for (const s of sessions) {
      const old = was?.get(s.id)
      if (!s.open || old === s.status || (was && old === undefined)) continue
      const one = { id: s.id, title: s.title, project: s.project, needs: false }, looking = s.id === seen && document.hasFocus()
      if (s.status === 'needs-you') { if (was || !list.some((n) => n.id === s.id && n.needs)) add({ ...one, needs: true, text: s.note || 'It needs you' }, !looking) }
      else if (!was) continue
      else if (s.status === 'done') add({ ...one, text: 'Done' }, !looking)
      else if (s.status === 'ended' && s.exitCode) add({ ...one, text: `Ended with code ${s.exitCode}` }, !looking)
      // it was answered, so it does not ask anymore
      else if (old === 'needs-you') setList((l) => l.filter((n) => n.id !== s.id))
    }
  }, [sessions])
  useEffect(() => {
    const was = chats.current, now = new Map(outside.map((c) => [c.chatId, c.elsewhere ?? '']))
    chats.current = now
    for (const c of outside) if (was.get(c.chatId) === 'working' && c.elsewhere === 'open') add({ id: c.chatId, outside: true, title: c.title, project: c.project, needs: false, text: 'Stopped working, in another terminal' }, true)
  }, [outside])
  // a version is told once, and goes from the list when it is installed
  useEffect(() => {
    const told = localStorage.getItem(TOLD)
    if (told && told.split(' ')[0] !== running) { localStorage.removeItem(TOLD); setList((l) => l.filter((n) => n.id !== UPDATE)) }
    if (!version || told === `${running} ${version}`) return
    localStorage.setItem(TOLD, `${running} ${version}`)
    add({ id: UPDATE, title: `shellBay ${version} is ready`, project: '', needs: false, text: 'Click to update. Your sessions keep running.' }, true)
  }, [version])
  // each newer agent version is told once, and goes from the list when it is installed
  useEffect(() => {
    if (!agents.length) return
    const out = outdated(agents), told = new Set((localStorage.getItem(AGENTS_TOLD) ?? '').split(' ').filter(Boolean))
    setList((l) => l.filter((n) => !isAgentNews(n.id) || out.some((a) => n.id === `agent:${a.agent}`)))
    for (const a of out) {
      const key = `${a.agent}@${a.latest}`
      if (told.has(key)) continue
      told.add(key)
      add({ id: `agent:${a.agent}`, title: `${nameOf(a.agent)} ${a.latest} is out`, project: '', needs: false, text: `You have ${a.version}. Click to update it.` }, true)
    }
    localStorage.setItem(AGENTS_TOLD, [...told].join(' '))
  }, [agents])
  // looking at it is reading it
  useEffect(() => {
    const look = () => { if (seen && document.hasFocus()) setList((l) => (l.some((n) => n.unread && n.id === seen) ? l.map((n) => (n.id === seen ? { ...n, unread: false } : n)) : l)) }
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [seen])
  return { list, readAll: () => setList((l) => (l.some((n) => n.unread) ? l.map((n) => ({ ...n, unread: false })) : l)), clear: () => setList([]) }
}

export function Bell({ news, onPick, onUpdate, onAgents }: { news: ReturnType<typeof useNews>; onPick(n: { id: string; outside?: boolean }): void; onUpdate(): void; onAgents(): void }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), unread = news.list.filter((n) => n.unread).length
  const close = () => { setOpen(false); news.readAll() }
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) close() }, esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', esc, true); window.addEventListener('blur', close)
    // Windows keeps clicks on the part that moves the window, so that stops while this is open
    document.documentElement.classList.add('held')
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc, true); window.removeEventListener('blur', close); document.documentElement.classList.remove('held') }
  }, [open])
  return (
    <div className="bell" ref={box}>
      <button className="tool" aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'} title="Notifications" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <svg viewBox="0 0 24 24" aria-hidden><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z" /></svg>
        {unread > 0 && <i>{unread > 9 ? '9+' : unread}</i>}
      </button>
      {open && (
        <div className="news" role="dialog" aria-label="Notifications">
          <header><h2>Notifications</h2>{news.list.length > 0 && <button className="link" onClick={news.clear}>Clear</button>}</header>
          {!news.list.length && <p>Nothing yet. When an agent needs you or finishes, or shellBay or an agent has an update, it shows up here.</p>}
          <div>
            {news.list.map((n) => (
              <button key={n.key} className={n.unread ? 'unread' : ''} onClick={() => { close(); if (n.id === UPDATE) onUpdate(); else if (isAgentNews(n.id)) onAgents(); else onPick(n) }}>
                <b>{n.title}</b><em>{ago(n.at)}</em><span className={n.needs ? 'needs' : ''}>{n.text}</span>{n.project && <span>{n.project}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
