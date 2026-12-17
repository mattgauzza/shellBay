import { useState, type RefObject } from 'react'
import type { Hit, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import type { Was } from './Cut.tsx'
import type { Open } from './Prompts.tsx'
import { current, projectKey } from './store.ts'

export type Toast = { text: string; undo?: () => void }
type Props = {
  project: string | null; sessions: Session[]; lastFolder: RefObject<string>
  /** The session to show when this one is closed. Null when another one is on screen. */
  near(s: Session): Session | null
  /** Turns to something else when what is on screen goes with these. */
  onClosedAll(all: Session[]): void
  setPicked(id: string): void; setOpen(o: Open): void; setToast(t: Toast | null): void; setRenaming(id: string | null): void; tryTo(p: Promise<unknown>): void
}

const WHY: Record<string, string> = { 'no-folder': 'its folder is gone', 'skips-permissions': 'it skips permission checks, so open it by itself', 'open-elsewhere': 'it is open in another terminal', 'busy-elsewhere': 'it is working in another terminal' }

/** The server a past session was on. */
const serverOf = (c: Hit) => (c.root.startsWith('ssh://') ? c.root.slice(6) : undefined)

/** Opening, closing and renaming sessions, with the questions and messages that go with them. */
export function useActions({ project, sessions, near, onClosedAll, setPicked, setOpen, setToast, setRenaming, lastFolder, tryTo }: Props) {
  /** The chat or session that was clicked and is being opened. */
  const [busyWith, setBusyWith] = useState<string | null>(null)
  /** With "quiet" nobody clicked, so anything that would need an answer is left for later. */
  const reopen = async (s: Session, more: object = {}, quiet = false): Promise<void> => {
    setBusyWith(s.id)
    if (s.open && !quiet) setPicked(s.id) // at once, so that it does not take the place of something opened meanwhile
    try {
      await bay.ask('reopen', { id: s.id, ...more })
      if (!s.open) setPicked(s.id)
    } catch (e: any) {
      if (quiet) return
      if (e.code === 'skips-permissions') return setOpen({ t: 'permissions', session: s })
      if (e.code === 'open-elsewhere') return setOpen({ t: 'take', title: s.title, go: () => void reopen(s, { ...more, take: true }) })
      setToast({ text: e.code === 'no-folder' ? `${s.cwd} is gone. Choose where it is now.` : e.message })
      if (e.code !== 'no-folder') return
      const cwd = await bay.pickFolder('')
      if (cwd) return reopen(s, { ...more, cwd })
    } finally { setBusyWith(null) }
  }
  const resume = async (c: RecentChat, take = false): Promise<void> => {
    setBusyWith(c.chatId)
    try {
      const s: Session = await bay.ask('create', { command: c.agent, cwd: c.cwd, chatId: c.chatId, title: c.title, asked: c.asked, take })
      setPicked(s.id)
    } catch (e: any) {
      if (e.code === 'open-elsewhere') setOpen({ t: 'take', title: c.title, go: () => void resume(c, true) })
      else setToast({ text: e.message })
    } finally { setBusyWith(null) }
  }
  const undo = (s: Session) => { setToast(null); tryTo(bay.ask('undo', { id: s.id }).then(() => setPicked(s.id))) }
  const close = (s: Session, sure = false) => {
    if (!sure && (s.status === 'working' || s.status === 'needs-you')) return setOpen({ t: 'close', session: s })
    const after = near(s)
    if (after) setPicked(after.id)
    tryTo(bay.ask('close', { id: s.id }).then(() => setToast({ text: `Closed ${s.title}`, undo: () => undo(s) })))
  }
  /** Closes every tab of a project. One question for all of them, and one undo. */
  const closeAll = (name: string, all: Session[], sure = false) => {
    if (!sure && all.some((s) => s.status === 'working' || s.status === 'needs-you' || s.status === 'running')) return setOpen({ t: 'close-all', name, sessions: all })
    onClosedAll(all)
    const back = () => { setToast(null); tryTo(Promise.all(all.map((s) => bay.ask('undo', { id: s.id }))).then(() => setPicked(all[0].id))) }
    tryTo(Promise.all(all.map((s) => bay.ask('close', { id: s.id }))).then(() => setToast({ text: `Closed ${name}`, undo: back })))
  }
  const create = async (command: string, cwd: string, server?: string, account?: string) => {
    const s: Session = await bay.ask('create', { command, cwd, ...(account && { account }), ...(server !== undefined && { server }) })
    if (server === undefined) lastFolder.current = cwd
    if (project && projectKey(s) !== project) setToast({ text: `${s.title} is in the main window, because it is another project` })
    setPicked(s.id)
    setOpen(null)
  }
  const rename = (id: string, title: string | null) => {
    setRenaming(null)
    if (title?.trim() && title !== sessions.find((s) => s.id === id)?.title) tryTo(bay.ask('rename', { id, title }))
  }
  /** Opens something from the history: shows it if it is here, and continues or runs it again if not. */
  const here = (c: Hit) => current().sessions.find((x) => x.id === c.chatId || x.chatId === c.chatId)
  const openPast = (c: Hit) => {
    const s = here(c)
    if (s?.open && !sessions.includes(s)) return bay.popProject(s.projectRoot) // its project has a window of its own
    if (s) return s.open ? setPicked(s.id) : void reopen(s)
    if (c.agent === 'command' || c.agent === 'shell') return tryTo(create(c.asked, c.cwd, serverOf(c)))
    void resume({ agent: c.agent, chatId: c.chatId, cwd: c.cwd, title: c.title, at: c.at, asked: c.asked, project: c.project, projectRoot: c.root })
  }
  /** Opens several at once. One that cannot be opened does not stop the others. */
  const openAll = async (items: Hit[]) => {
    const failed: string[] = []
    let first: string | null = null, opened = 0
    for (const c of items) {
      const s = here(c)
      if (s?.open && s.endedAt === null) continue
      setBusyWith(c.chatId)
      try {
        const command = c.agent === 'command' || c.agent === 'shell'
        const r: Session = s ? await bay.ask('reopen', { id: s.id }) : await bay.ask('create', command ? { command: c.asked, cwd: c.cwd, ...(serverOf(c) && { server: serverOf(c) }) } : { command: c.agent, cwd: c.cwd, chatId: c.chatId, title: c.title, asked: c.asked })
        first ??= r.id
        opened++
      } catch (e: any) { failed.push(`${c.title} (${WHY[e.code] ?? e.message})`) }
    }
    setBusyWith(null)
    if (first) setPicked(first)
    setToast({ text: failed.length ? `Reopened ${opened}. Not opened: ${failed.join(', ')}` : opened ? `Reopened ${opened}` : 'They are all open already' })
  }
  /** Opens again what was cut off when the PC or shellBay stopped. One that cannot be opened does not stop the others. */
  const reopenCut = async (all: Was[]) => {
    const failed: string[] = []
    let first: string | null = null
    for (const w of all) {
      setBusyWith(w.id)
      const s = w.session ?? current().sessions.find((x) => x.chatId === w.id), c = w.chat
      const asked = s ? bay.ask('reopen', { id: s.id })
        // a shell opens in its folder. What ran in it is typed in and not run: that could do harm
        : c!.agent === 'shell' ? bay.ask('create', { command: '', cwd: c!.cwd }).then((r: Session) => { if (c!.asked) bay.write(r.id, (c!.asked.startsWith('"') ? '& ' : '') + c!.asked); return r })
        : bay.ask('create', { command: c!.agent, cwd: c!.cwd, chatId: c!.chatId, title: c!.title, asked: c!.asked })
      await asked.then((r: Session) => { first ??= r.id }, (e) => failed.push(`${w.title} (${WHY[e.code] ?? e.message})`))
    }
    setBusyWith(null)
    if (first) setPicked(first)
    setToast({ text: failed.length ? `Reopened ${all.length - failed.length}. Not opened: ${failed.join(', ')}` : `Reopened ${all.length}` })
  }
  /** Continues what was open when shellBay stopped. Nobody clicked, so one that needs an answer is left for later. */
  const restore = async (all: Session[], why?: string) => {
    let n = 0
    for (const s of all) await bay.ask('reopen', { id: s.id }).then(() => { n++ }, () => {})
    if (why ? n : n > 1) setToast({ text: why ?? `Brought back ${n} sessions from last time` })
  }
  /** Moves chats here from other terminals. One that cannot be moved stays where it is. */
  const gather = async (chats: RecentChat[], tidy: boolean) => {
    const failed: string[] = [], moved = new Set<string>(), shells = tidy ? await bay.shells(chats.map((c) => c.chatId)).catch(() => []) : []
    let first: string | null = null
    for (const c of chats) {
      setBusyWith(c.chatId)
      await bay.ask('create', { command: c.agent, cwd: c.cwd, chatId: c.chatId, title: c.title, asked: c.asked, take: true }).then((s: Session) => { first ??= s.id; moved.add(c.chatId) }, (e) => failed.push(`${c.title} (${WHY[e.code] ?? e.message})`))
    }
    setBusyWith(null)
    if (first) setPicked(first)
    const empty = shells.filter((x) => moved.has(x.chat)), closed = empty.length ? await bay.closeEmpty(empty).catch(() => 0) : 0
    setToast({ text: `Brought in ${moved.size}${closed ? ` and closed ${closed} ${closed === 1 ? 'window' : 'windows'}` : ''}.${failed.length ? ` Not moved: ${failed.join(', ')}` : ''}` })
  }
  return { restore, gather, openPast, openAll, reopenCut, busyWith, reopen, resume, undo, close, closeAll, create, rename }
}
