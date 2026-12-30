import { sizeBy } from './size.ts'
import { useIdeaQueue } from './ideas.ts'
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Hit, Info, RecentChat, CutChat, Helper, Program } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { chatCalled } from '../shared/drag.ts'
import { Gather } from './Gather.tsx'
import { Bell, useNews } from './Bell.tsx'
import { usePairs } from './Tree.tsx'
import { Heart, Support } from './Support.tsx'
import { Home } from './Home.tsx'
import { useHelpers } from './Agents.tsx'
import { Asked, Waiting } from './Asked.tsx'
import { addToMessage, Chat, startWith } from './Chat.tsx'
import { Cut, cutOff, type Was } from './Cut.tsx'
import { FilesPanel } from './FilesPanel.tsx'
import { NewSession } from './NewSession.tsx'
import { History } from './History.tsx'
import { ALL, PAGES, QUICK_ASK, type Page } from './pages.tsx'
import { Ask, SITES, type Site } from './Ask.tsx'
import { Live } from './Live.tsx'
import { Schedule } from './Schedule.tsx'
import { Servers } from './Servers.tsx'
import { Search, type Command } from './Search.tsx'
import { Prompts, type Open } from './Prompts.tsx'
import { Project, type Opened } from './Project.tsx'
import { Review } from './Review.tsx'
import { markUndone, Reading, type Rewind } from './Reading.tsx'
import { RewindDialog } from './RewindDialog.tsx'
import { useAsChat } from './useAsChat.ts'
import { hostOf, Sidebar } from './Sidebar.tsx'
import { agentName, answered, closedOnes, grouped, isAgent, projectKey, useStore, whenDragged, whenShown, type Dragged } from './store.ts'
import { TextMenu } from './TextMenu.tsx'
import { Menu } from './Menu.tsx'
import { noteOf, toldOf, toldOfPast, type Told } from './note.ts'
import { restores, Settings, TO_BETA } from './Settings.tsx'
import { Storage } from './Storage.tsx'
import { Tabs } from './Tabs.tsx'
import { useActions, type Toast } from './useActions.ts'
import { useKeys } from './useKeys.ts'
import type { Other } from './useSuggest.tsx'
import { ProgramPage } from './ProgramPage.tsx'
import { Renew } from './Renew.tsx'
import { useFiles } from './useFiles.ts'
import { usePrograms } from './Programs.tsx'
import { useProjects } from './useProjects.ts'
import { useRecent } from './useRecent.ts'
import { copyText, pasteText, putText, shown, Terminal, scrollTo } from './Terminal.tsx'
import { busyText, useLoad } from './Usage.tsx'
import { WindowButtons } from './WindowButtons.tsx'

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
const width0 = (n: number) => clamp(n, 200, 520), font0 = (n: number) => clamp(n, 9, 26)
/** The shortcuts that make sense in a window with one session. */
const ALONE = ['copy', 'paste', 'top', 'bottom', 'new-line', 'bigger', 'smaller', 'close']
const UNDO_MS = 10_000

const pickedKey = (i: Info) => (i.project ? `picked ${i.project}` : 'picked')

export function App({ info }: { info: Info }) {
  const [changes, setChanges] = useState<{ of: string; name: string; from: Page | null } | null>(null), asChat = useAsChat()
  const filesKey = info.popped ? 'files alone' : 'files'
  const { sessions: everything, popped, projects, link, linkText, saving, tunnels, update, agents, history, historyText, epoch, asked } = useStore(), alone = info.popped, project = info.project
  // a project with its own window is listed there and not here
  const sessions = useMemo(() => (alone ? everything : everything.filter((s) => (project ? projectKey(s) === project : !projects.includes(projectKey(s))))), [everything, projects])
  // queued ideas go from the main window only, so one is never sent twice
  useIdeaQueue(alone || project ? [] : everything)
  /** A chat that is open in a terminal outside shellBay, and shown here as it grows. */
  const [watching, setWatching] = useState<RecentChat | null>(null)
  const [picked, setPickedOnly] = useState<string | null>(() => localStorage.getItem(pickedKey(info))), [page, setPage] = useState<Page | null>(null), [pages, setPages] = useState<Page[]>([])
  /** What changed since the last commit, in a tab of its own. */
  const showChanges = (of: string, name: string, from: Page | null) => { setChanges({ of, name, from }); showPage('changes') }
  const showPage = (p: Page) => { setPages((l) => (l.includes(p) ? l : [...l, p])); setPage(p) }, closePage = (p: Page) => { setPages((l) => l.filter((x) => x !== p)); setPage((n) => (n === p ? null : n)) }
  useEffect(() => { const open = () => showPage('settings'); addEventListener(TO_BETA, open); return () => removeEventListener(TO_BETA, open) }, [])
  const setPicked = (id: string) => { setPickedOnly(id); setPage(null) }
  /** Goes up when a tab is clicked, so that the list moves to what it shows. */
  const [seek, setSeek] = useState(0)
  const [open, setOpen] = useState<Open>(null), [renaming, setRenaming] = useState<string | null>(null), [toast, setToast] = useState<Toast | null>(null)
  const [files, setFiles] = useState(() => (alone ? localStorage.getItem(filesKey) === '1' : localStorage.getItem(filesKey) !== '0'))
  useEffect(() => { localStorage.setItem(filesKey, files ? '1' : '0') }, [files])
  const [narrow, setNarrow] = useState(() => localStorage.getItem('narrow') === '1')
  const [width, setWidth] = useState(() => width0(Number(localStorage.getItem('width')) || 310)), [fontSize, setFontSize] = useState(() => font0(Number(localStorage.getItem('font')) || 14))
  const { recent, outside, refresh } = useRecent(everything, project, !!alone), { places, putAway, reading: finding } = useProjects({ sessions, outside, recent, project, apart: projects, shells: info.shells, off: !!alone })
  const roots = useMemo(() => places.map((g) => g.root).filter((r) => r && !r.startsWith('ssh://')), [places]), { programs, lookAgain } = usePrograms(roots)
  const list = useMemo(() => (alone ? grouped(sessions).flatMap((g) => g.sessions) : places.flatMap((g) => g.sessions)), [sessions, places])
  const now = (alone ? sessions.find((s) => s.id === alone) : list.find((s) => s.id === picked) ?? list[0]) ?? null
  // the keeper does not put the session on screen to sleep, and wakes it when it sleeps. A window out of sight shows nothing
  const shownId = !page && now ? now.id : null
  useEffect(() => {
    const tell = () => void bay.ask('showing', { ids: shownId && document.visibilityState === 'visible' ? [shownId] : [] }).catch(() => {})
    tell()
    document.addEventListener('visibilitychange', tell)
    return () => document.removeEventListener('visibilitychange', tell)
  }, [shownId])
  /** The session on screen is shown as messages instead of its terminal. */
  const chatting = asChat.is(now)
  // every open session, project by project. They stay where they are while the list follows what happened last
  const tabs = useMemo(() => (alone ? (now ? [now] : []) : grouped(sessions).flatMap((g) => g.sessions)), [sessions, now])
  // "Quiet 12 min" has to move on by itself
  const [, tick] = useState(0), quiet = everything.some((s) => s.status === 'quiet')
  useEffect(() => { if (!quiet) return; const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t) }, [quiet])
  const lastFolder = useRef(info.folder), host = now?.url ? hostOf(now.url) : null
  const [installed, setInstalled] = useState<Record<string, boolean>>({})
  useEffect(() => { if (!alone) void bay.installed().then(setInstalled, () => {}) }, [])

  // only what you picked is remembered. While the one you had open is still being opened again, another stands in for it, and that is not kept
  useEffect(() => { if (!alone && picked) localStorage.setItem(pickedKey(info), picked) }, [picked])
  useEffect(() => { document.title = now ? `${now.title} - shellBay` : 'shellBay' }, [now?.title])
  useEffect(() => { localStorage.setItem('narrow', narrow ? '1' : '0') }, [narrow])
  useEffect(() => { localStorage.setItem('width', String(width)) }, [width])
  useEffect(() => { localStorage.setItem('font', String(fontSize)) }, [fontSize])
  // in a terminal its own text, and everything anywhere else
  const textBy = (by: number) => { if (document.activeElement?.closest('.xterm')) setFontSize((n) => font0(n + by)); else sizeBy(by) }
  useEffect(() => whenShown(setPicked), [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), toast.undo ? UNDO_MS : 6000)
    return () => clearTimeout(t)
  }, [toast])
  // looking at a finished session marks it as seen
  useEffect(() => {
    const look = () => { if (now?.status === 'done' && document.hasFocus()) void bay.ask('seen', { id: now.id }).catch(() => {}) }
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [now?.id, now?.status])

  const knownProjects = grouped(sessions).filter((g) => !g.root.startsWith('ssh://')).map((g) => ({ name: g.name, root: g.root }))
  const tryTo = (p: Promise<unknown>) => void p.catch((e) => setToast({ text: e.message }))
  const pick = (id: string) => {
    setHelper(null)
    setPicked(id)
    if (popped.includes(id)) bay.popOut(id)
    else if (id === now?.id) shown?.term.focus()
  }
  /** After the last one of a project means before whatever follows that project. */
  const move = (id: string, before: string | null) => {
    const s = tabs.find((x) => x.id === id), last = tabs.findLastIndex((x) => !!s && projectKey(x) === projectKey(s))
    tryTo(bay.ask('move', { id, before: before ?? tabs[last + 1]?.id ?? null }))
  }
  const near = (s: Session) => {
    if (s.id !== now?.id) return null
    const beside = (l: Session[]) => { const i = l.findIndex((x) => x.id === s.id); return l[i + 1] ?? l[i - 1] }
    return beside(tabs.filter((x) => projectKey(x) === projectKey(s))) ?? beside(tabs) ?? null
  }
  const { restore, openPast, openAll, reopenCut, gather, busyWith, reopen, resume, undo, close, closeAll, create, rename } = useActions({ project, sessions, near, onClosedAll: (all) => { putAway(all[0].projectRoot); const gone = (s: Session) => all.some((x) => x.id === s.id), rest = tabs.find((s) => !gone(s)); if (now && gone(now) && rest) setPicked(rest.id); if (page === 'project' && shownProject?.root.toLowerCase() === projectKey(all[0])) closePage('project') }, setPicked, setOpen, setToast, setRenaming, lastFolder, tryTo })
  // what stopped with the PC, here and in outside terminals. One session here is offered by its own banner.
  const [cutChats, setCutChats] = useState<CutChat[]>([])
  useEffect(() => { if (!alone) void bay.cut().then(setCutChats, () => {}) }, [])
  /** What was open is being brought back, so it is too early to ask about the rest. */
  const [restoring, setRestoring] = useState(!alone && restores())
  const offered = useMemo(() => { if (restoring) return []; const all = cutOff(sessions, cutChats.filter((c) => !project || c.projectRoot.toLowerCase() === project)); return all.length === 1 && all[0].session ? [] : all }, [sessions, cutChats, project, restoring])
  /** What is not opened now is not offered again. It stays in the list and in History. */
  const settleCut = async (picked: Was[], among: Was[]) => {
    const rest = among.filter((w) => !picked.includes(w))
    setOpen(null)
    if (picked.length) await reopenCut(picked)
    for (const w of rest) if (w.session) tryTo(bay.ask('leave', { id: w.id }))
    const chats = among.flatMap((w) => (w.chat ? [w.chat.chatId] : []))
    if (chats.length) { setCutChats((was) => was.filter((c) => !chats.includes(c.chatId))); tryTo(bay.dropCut(chats)) }
  }
  const cutIn = (root?: string) => (root ? offered.filter((w) => w.root.toLowerCase() === root.toLowerCase()) : offered)
  const goesOn = (s: Session | null | undefined): s is Session => !!s && s.endedAt !== null && isAgent(s) && s.started && !!s.chatId
  /** Shows a session that was clicked. A chat that ended is continued. A command is not: running it again could do harm. */
  const choose = (id: string) => { const s = list.find((x) => x.id === id); pick(id); if (goesOn(s) && !popped.includes(id) && busyWith !== id) void reopen(s) }
  // what was on screen when shellBay was ended goes on by itself
  const greeted = useRef(false)
  useEffect(() => {
    if (!epoch || greeted.current) return
    greeted.current = true
    if (alone) { if (goesOn(now) && now.interrupted) void reopen(now, {}, true); return }
    if (!restoring) return
    // the one on screen first. The others from the bottom up, so that the projects stay in their order
    const back = list.filter((s) => s.interrupted && s.endedAt !== null && ((s.agent === 'shell' && !s.remote) || goesOn(s))), first = back.filter((s) => s.id === now?.id)
    void restore([...first, ...back.filter((s) => s.id !== now?.id).reverse()]).finally(() => setRestoring(false))
  }, [epoch])
  // one that was ended from outside while it was open here comes back, but not again and again
  const ran = useRef(new Set<string>()), brought = useRef(new Map<string, number>())
  useEffect(() => {
    const mine = alone ? (now ? [now] : []) : list.filter((s) => !popped.includes(s.id))
    const back = mine.filter((s) => s.endedAt !== null && s.interrupted && ran.current.has(s.id) && goesOn(s) && Date.now() - (brought.current.get(s.id) ?? 0) > 60_000)
    for (const s of mine) if (s.endedAt === null) ran.current.add(s.id); else ran.current.delete(s.id)
    if (!epoch || !back.length) return
    for (const s of back) brought.current.set(s.id, Date.now())
    void restore(back, back.length === 1 ? `${back[0].title} stopped unexpectedly, so it was opened again` : `${back.length} sessions stopped unexpectedly, so they were opened again`)
  }, [list, now, epoch])
  /** The program whose page is open. */
  const [shownProgram, setShownProgram] = useState<Program | null>(null), showProgram = (x: Program) => { setShownProgram(x); showPage('program') }
  /** The project whose page is open. */
  const [shownProject, setShownProject] = useState<Opened | null>(null)
  const showProject = (root: string, folder = root) => {
    const key = root.toLowerCase(), p = places.find((x) => x.key === key)
    if (!project && projects.includes(key)) return bay.popProject(root)
    setShownProject({ root, folder, name: p?.name || root.split(/[\\/]/).filter(Boolean).at(-1) || root })
    showPage('project')
  }
  const findProject = async () => { const folder = await bay.pickFolder(lastFolder.current).catch(() => null), a = folder && await bay.about(folder).catch(() => null); if (a) showProject(a.root, a.folder) }
  // a folder opened from Explorer
  useEffect(() => {
    if (!asked || !epoch) return
    answered()
    setOpen(null)
    showProject(asked.root, asked.folder)
  }, [asked, epoch])
  const zone = narrow ? 220 : width, /** On the list or on the tabs. */ lands = (e: Dragged) => e.x !== null && (e.x < zone || (e.y ?? 99) < 44), [dragged, setDragged] = useState<{ own: boolean; inside: boolean } | null>(null)
  const drag = async (e: Dragged) => {
    setDragged(e.t === 'drag' && e.x !== null ? { own: !!e.own, inside: lands(e) } : null)
    if (e.t !== 'drop' || !lands(e)) return
    if (e.own) return bay.putBack(e.own)
    const c = chatCalled(e.title, [...outside, ...(recent ?? [])]) ?? chatCalled(e.title, await refresh())
    if (c) void resume(c)
    else setOpen({ t: 'which', title: e.title })
  }
  const onDrag = useRef(drag)
  onDrag.current = drag
  useEffect(() => whenDragged((e) => void onDrag.current(e)), [])
  /** The folder a new session starts in. One on a server is not on this PC. */
  const near0 = () => (now && !now.remote ? now.cwd : lastFolder.current)
  /** Does what a shortcut or menu entry names. False means the key is not used here and goes to the program. */
  const run = (name: string, on: Session | null = now): boolean => {
    if (alone && !ALONE.includes(name)) return false
    const i = list.findIndex((s) => s.id === now?.id)
    const step = (d: number) => { const s = tabs[(tabs.findIndex((x) => x.id === now?.id) + d + tabs.length) % tabs.length]; if (s) pick(s.id) }
    if (name.startsWith('jump-')) {
      const s = list[Number(name.slice(5)) - 1]
      if (s) choose(s.id)
      return true
    }
    switch (name) {
      case 'search': if (page === 'search') setPage(null); else showPage('search'); break
      case 'history': if (page === 'history') setPage(null); else showPage('history'); break
      case 'next': step(1); break
      case 'previous': step(-1); break
      case 'next-needy': {
        const s = [...list.slice(i + 1), ...list.slice(0, i + 1)].find((x) => x.status === 'needs-you')
        if (s) pick(s.id)
        else setToast({ text: 'Nothing needs you' })
        break
      }
      case 'reopen-last': {
        const s = closedOnes(sessions)[0]
        if (s) void reopen(s)
        else setToast({ text: 'Nothing was closed' })
        break
      }
      case 'new': setOpen({ t: 'new', folder: near0(), ...(now?.remote && { server: now.remote.host }) }); break
      case 'close': if (page && !on) closePage(page); else if (on) close(on); break
      case 'rename': if (on) { setNarrow(false); setRenaming(on.id) } break
      case 'toggle-sidebar': setNarrow((n) => !n); break
      case 'to-terminal': if (on) choose(on.id); break
      case 'copy': copyText(); break
      case 'paste': pasteText(); break
      case 'new-line': if (!now || (!isAgent(now) && !now.remote?.chat)) return false; bay.write(now.id, '\x1b\r'); break
      case 'top': case 'bottom': scrollTo(name); break
      case 'bigger': textBy(1); break
      case 'smaller': textBy(-1); break
      default: return false
    }
    return true
  }

  useKeys({ run, list, now: page ? null : now, info })

  const [question, setQuestion] = useState<{ site: Site; text: string; n: number } | null>(null)
  const askSite = (site: Site, text: string) => {
    // Gemini's address takes no question, so it is ready to be pasted
    if (site === 'gemini' && text) { bay.copy(text); setToast({ text: 'Your question is copied. Press Ctrl+V in Gemini.' }) }
    setQuestion((q) => ({ site, text, n: (q?.n ?? 0) + 1 })); showPage('ask')
  }
  /** Opens a copy of a chat in a tab of its own. Only for agents that can copy one. */
  const sideChat = (s: Session) => {
    const command = !s.remote && s.started && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s.chatId ?? '') ? { claude: `claude --resume ${s.chatId} --fork-session`, codex: `codex fork ${s.chatId}` }[s.agent as string] : undefined
    return command ? () => void bay.ask('create', { command, cwd: s.cwd, title: `Side chat: ${s.title}`, ...(s.account && { account: s.account }) }).then((n: Session) => { asChat.set(n, s.agent === 'claude'); setPicked(n.id) /* a copy in Codex shows what was said before only in its terminal */ }, (e: Error) => setToast({ text: e.message })) : undefined
  }
  /** The model it was started with. A copy would have the usual one. */
  const model = (s: Session) => /\s(?:--model|-m)[ =][\w.:[\]-]+/.exec(s.command)?.[0] ?? ''
  /** The program a session runs, as it was typed, so a copy runs the same one. */
  const programOf = (s: Session) => /^\s*(?:&\s*)?(?:"[^"]+"|'[^']+'|\S+)/.exec(s.command)?.[0].trim() || s.agent
  const fork = (s: Session) => !s.remote && s.started && s.chatId && (s.agent === 'claude' || s.agent === 'codex') ? (at: number) => void bay.forkChat(s.id, at)
    .then((chatId) => bay.ask('create', { command: programOf(s) + model(s), chatId, cwd: s.cwd, title: `Fork: ${s.title}`, ...(s.account && { account: s.account }) }))
    // Codex gives a copy the name of the first chat
    .then((n: Session) => bay.ask('rename', { id: n.id, title: `Fork: ${s.title}` }).then(() => n, () => n))
    .then((n: Session) => { asChat.set(n, s.agent === 'claude'); setPicked(n.id) }, (e: Error) => setToast({ text: e.message })) : undefined
  /** A chat an agent offered: it starts in the same folder, with the same agent and model, and its first message goes as soon as it is ready. */
  const offer = (s: Session) => (title: string, prompt: string) => (bay.ask('create', { command: programOf(s) + model(s), cwd: s.cwd, title, ...(s.account && { account: s.account }) }) as Promise<Session>)
    .then(async (n) => {
      asChat.set(n, true); setPicked(n.id)
      for (let i = 0; ; i++) { try { await bay.say(n.id, prompt); return } catch (e) { if (i >= 40) throw e; await new Promise((r) => setTimeout(r, 500)) } }
    })
  /** Going back to before a message, once it was asked for. */
  const [rewinding, setRewinding] = useState<{ s: Session; r: Rewind } | null>(null)
  const rewind = (s: Session) => !s.remote && s.started && s.chatId && (s.agent === 'claude' || s.agent === 'codex') ? (r: Rewind) => setRewinding({ s, r }) : undefined
  const goBack = async (s: Session, r: Rewind) => {
    const failed: string[] = [], done: string[] = []
    // the latest first, since a later change can sit on top of an earlier one
    for (const c of [...r.changes].reverse()) {
      try { await bay.undoChange(s.id, c.file, c.change); done.push(c.key) } catch (e) { failed.push(`${c.file.split(/[\\/]/).pop()}: ${(e as Error).message}`) }
    }
    markUndone(s.chatId!, done)
    try {
      const title = `Rewind: ${s.title}`, account = s.account ? { account: s.account } : {}
      const n: Session = r.before === null ? await bay.ask('create', { command: programOf(s) + model(s), cwd: s.cwd, title, ...account })
        : await bay.forkChat(s.id, r.before).then((chatId) => bay.ask('create', { command: programOf(s) + model(s), chatId, cwd: s.cwd, title, ...account }))
      if (r.before !== null) await bay.ask('rename', { id: n.id, title }).catch(() => null)
      startWith(n.id, r.text)
      asChat.set(n, s.agent === 'claude' || r.before === null); setPicked(n.id)
    } catch (e) { failed.push((e as Error).message) }
    const undid = done.length ? `Undid ${done.length === 1 ? '1 change' : `${done.length} changes`}.` : ''
    if (failed.length) setToast({ text: `${undid} ${failed.length === 1 ? 'One thing did not work' : `${failed.length} things did not work`}: ${failed.join(' ')}`.trim() })
    else if (undid) setToast({ text: undid })
  }
  /** What the agent on screen can be told about, the latest first. */
  const others = (): Other[] => {
    const seen = new Set([now?.chatId]), past = [...outside, ...(recent ?? [])].map((c) => ({ told: { agent: c.agent, account: c.account, chatId: c.chatId, title: c.title || 'Untitled', cwd: c.cwd } as Told, project: c.project, at: c.at }))
    return [...everything.map((s) => ({ told: toldOf(s), project: s.project, at: s.movedAt ?? s.createdAt })), ...past].sort((a, b) => b.at - a.at).flatMap(({ told, project }) => (told && !seen.has(told.chatId) && seen.add(told.chatId) ? [{ told, project }] : []))
  }
  const commands: Command[] = [
    { name: 'New session', keys: 'Ctrl+Shift+N', run: () => run('new') },
    ...[...ALL, 'settings' as const].filter((p) => p !== 'search').map((p) => ({ name: PAGES[p].name, keys: PAGES[p].keys, run: () => showPage(p) })),
    { name: 'Open a project', run: () => void findProject() },
    ...(now && !now.remote ? [{ name: `Show everything in ${now.project}`, run: () => showProject(now.projectRoot) }] : []),
    { name: 'Next that needs you', keys: 'Ctrl+Shift+A', run: () => run('next-needy') },
    ...(now ? [
      { name: 'Rename this session', keys: 'F2 in the list', run: () => run('rename') },
      { name: 'Move this session to its own window', run: () => bay.popOut(now.id) },
      ...(project ? [] : [{ name: `Move ${now.project} to its own window`, run: () => bay.popProject(now.projectRoot) }]),
      { name: 'Close this session', keys: 'Ctrl+Shift+W', run: () => run('close') }
    ] : []),
    { name: 'Reopen the last closed session', keys: 'Ctrl+Shift+T', run: () => run('reopen-last') },
    { name: narrow ? 'Show the list' : 'Collapse the list', keys: 'Ctrl+B', run: () => run('toggle-sidebar') },
    ...(asChat.can(now) ? [{ name: chatting ? 'Show the terminal' : 'Show this as a chat', run: () => { setPage(null); asChat.set(now!, !chatting) } }] : []),
    { name: files ? 'Hide files' : 'Show files', run: () => setFiles(!files) },
    { name: 'Change shortcuts', run: () => bay.openKeys() }
  ]
  const dragEdge = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget, move = (m: PointerEvent) => setWidth(width0(m.clientX))
    el.setPointerCapture(e.pointerId)
    el.addEventListener('pointermove', move)
    el.addEventListener('lostpointercapture', () => el.removeEventListener('pointermove', move), { once: true })
  }

  const pairs = usePairs(sessions, outside)
  // the agents each session started, and the one being read instead of the terminal
  const helpers = useHelpers(sessions, page ? null : now), [helper, setHelper] = useState<{ of: string; one: Helper } | null>(null), reads = helper && helper.of === now?.id ? helper.one : null
  const [tab, setTab] = useState(() => localStorage.getItem('panel') ?? 'files'), turnTo = (t: string) => { setTab(t); localStorage.setItem('panel', t) }
  // a page this chat's agent opened shows once, by itself: right away, or when the person comes to the chat. Another chat's never takes the view away
  const { browser, browserOn } = useStore()
  const opened = browserOn && now ? browser?.tabs.findLast((t) => t.byAgent && t.chats[0] === now.id)?.id ?? 0 : 0
  const pagesShown = useRef(new Map<string, number>())
  useEffect(() => {
    if (!now || opened <= (pagesShown.current.get(now.id) ?? 0)) return
    pagesShown.current.set(now.id, opened)
    setFiles(true); turnTo('browser')
  }, [now?.id, opened])
  const openHelper = (s: Session, h: Helper | null) => { setPicked(s.id); if (h) setHelper({ of: s.id, one: h }); else { setFiles(true); turnTo('agents') } }
  const [from, setFrom] = useState<{ root: string; n: number } | null>(null), showMore = (root: string) => { setFrom((f) => ({ root, n: (f?.n ?? 0) + 1 })); showPage('history') }
  const showWindow = (pid: number) => void bay.showWindow(pid).then((ok) => { if (!ok) setToast({ text: 'Its window could not be brought forward' }) }, (e) => setToast({ text: e.message }))
  const watch = (c: RecentChat) => { setWatching(c); showPage('watch') }
  // Home is also what there is to see when nothing else is open. Null keeps it out altogether.
  const newIn = (f?: string) => { if (f?.startsWith('ssh://')) setOpen({ t: 'new', folder: lastFolder.current, server: f.slice(6) }); else if (f) setOpen({ t: 'new', folder: f }); else run('new') }
  const bare = !page && !now && !!epoch && !(projects.length && !project), atHome = alone ? null : page === 'home' || bare ? true : pages.includes('home') ? false : null
  const asking = useRef(false)
  // one that goes on by itself, or that has its own banner, is no reason to ask
  const left = offered.filter((w) => !(w.session && w.session.id === now?.id && goesOn(now))), asks = left.length > 1 || !!left[0]?.chat
  useEffect(() => { if (epoch && asks && !asking.current) { asking.current = true; showPage('home') } }, [epoch, asks])
  /** The background still runs an older version after an update. Looked at again when it connects again. */
  const [age, setAge] = useState<{ version: string; old: boolean } | null>(null), [renewing, setRenewing] = useState(false)
  useEffect(() => { if (epoch && !alone) void bay.keeperAge().then(setAge, () => {}) }, [epoch])
  /** What was open when the background was restarted, brought back once the new one has it. */
  const renewed = useRef<{ ids: string[]; gone: boolean } | null>(null)
  useEffect(() => {
    const r = renewed.current
    if (!r) return
    // the old one says they ended before it goes, and cannot open them again
    if (link === 'lost') r.gone = true
    const back = list.filter((s) => r.ids.includes(s.id))
    if (!r.gone || link !== 'ready' || back.some((s) => s.endedAt === null)) return
    renewed.current = null
    void restore(back, back.length === 1 ? `${back[0].title} goes on, on the new version` : `${back.length} sessions go on, on the new version`)
  }, [list, link])
  const toUpdate = () => { setToast({ text: 'Updating to the newest version. shellBay opens again by itself.' }); bay.installUpdate() }
  const [support, setSupport] = useState(false), news = useNews(sessions, outside, page ? null : now?.id ?? null, info.version, update?.version, agents)
  useEffect(() => { if (update?.failed) setToast({ text: 'The update could not be installed. Try again.' }) }, [update])
  /** Who the chat on screen is signed in as. */
  const [emails, setEmails] = useState<Record<string, string>>({}), own = now?.agent === 'claude' && !now.remote
  useEffect(() => { if (own) void bay.signedIn().then(setEmails, () => {}) }, [now?.id, now?.status, own])
  const who = own ? emails[now!.account ?? ''] ?? now!.account ?? '' : ''
  /** What can be done with a session, at the pointer. */
  const [menu, setMenu] = useState<{ name: string; x: number; y: number; items: [string, () => void][] } | null>(null)
  const copyNote = (t: Told) => void noteOf(t).then((text) => { bay.copy(text); setToast({ text: 'Copied. Paste it to another agent, and it can look into this session.' }) })
  const about = (t: Told | null): [string, () => void][] => (t ? [['Copy a note for another agent', () => copyNote(t)], ['Copy the session ID', () => bay.copy(t.chatId)]] : [])
  const menuOf = (e: MouseEvent, s: Session) => {
    e.preventDefault()
    const items = about(toldOf(s))
    if (!alone) items.push(['Rename', () => { setNarrow(false); setRenaming(s.id) }])
    if (!s.remote) items.push(['Open its folder', () => bay.openFolder(s.cwd)])
    if (!alone) items.push(popped.includes(s.id) ? ['Put it back here', () => bay.putBack(`session=${s.id}`)] : ['Move to a separate window', () => bay.popOut(s.id)], ['Close', () => close(s)])
    if (items.length) setMenu({ name: s.title, x: e.clientX, y: e.clientY, items })
  }
  const pastMenu = (e: MouseEvent, c: Hit) => { e.preventDefault(); setMenu({ name: c.title, x: e.clientX, y: e.clientY, items: [[isAgent(c) ? 'Continue the chat' : 'Run again', () => openPast(c)], ...about(toldOfPast(c)), ['Open its folder', () => bay.openFolder(c.cwd)]] }) }
  /** A session is being dragged onto the agent on screen. */
  const [telling, setTelling] = useState(false), hears = !!now && isAgent(now) && now.endedAt === null && !helper
  const tell = (e: DragEvent) => { if (!hears || !e.dataTransfer.types.includes('application/x-shellbay')) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setTelling(true) }
  const told = (e: DragEvent) => {
    setTelling(false)
    const s = everything.find((x) => x.id === e.dataTransfer.getData('application/x-shellbay')), t = s && toldOf(s)
    if (!hears || !s) return
    e.preventDefault()
    if (s.id === now!.id) return
    if (t) void noteOf(t).then((text) => (chatting ? addToMessage(now!.id, `${text} `) : putText(`${text} `))); else setToast({ text: 'There is no chat in that session to tell about' })
  }
  const work = useFiles(page ? null : now, files)
  const busy = useLoad(page ? null : now), away = !!now && !alone && popped.includes(now.id), ended = !!now && now.endedAt !== null
  return (
    <div className="app" style={{ gridTemplateColumns: alone ? '1fr' : `${narrow ? 56 : width}px minmax(0, 1fr)` }}>
      {!alone && (
        <Sidebar seek={seek} onProgram={showProgram} program={page === 'program' && shownProgram ? shownProgram.began + shownProgram.pid : null} programs={programs} onPrograms={(g) => { if (!page && now && projectKey(now) === g.key) { setFiles(true); turnTo('running') } else showProject(g.root) }} pairs={pairs} helpers={helpers} helper={page ? null : reads?.id ?? null} onHelper={openHelper} places={places} reading={finding} apart={project ? null : projects.flatMap((k) => everything.find((s) => s.open && projectKey(s) === k) ?? [])} popped={popped} now={page ? null : now?.id ?? null} page={bare ? 'home' : page} onPage={showPage} narrow={narrow} renaming={renaming} onPick={choose} onPickProject={showProject} shown={page === 'project' ? shownProject?.root.toLowerCase() ?? null : null} onNew={newIn}
          onToggle={() => run('toggle-sidebar')} onStartRename={(id) => { setNarrow(false); setRenaming(id) }} onRename={rename} onOpen={openPast} onMore={showMore} onShowWindow={showWindow} onWatch={watch} watched={page === 'watch' ? watching?.chatId ?? null : null} opening={busyWith} onClose={close} onPopOut={(id) => bay.popOut(id)} onMenu={menuOf} onPastMenu={pastMenu} onNote={copyNote} />
      )}
      {!alone && !narrow && <div className="edge" style={{ left: width - 3 }} onPointerDown={dragEdge} />}
      <main>
        <header className="bar">
          {now || pages.length ? <Tabs sessions={tabs} now={page ? '' : now?.id ?? ''} pages={pages} page={page} project={shownProject && { name: shownProject.name, key: shownProject.root.toLowerCase() }} program={shownProgram?.runs ?? null} changes={changes?.name ?? null} onProject={showProject} onPage={(x) => { setSeek((n) => n + 1); showPage(x) }} onClosePage={(x) => { if (x === 'project' && shownProject) putAway(shownProject.root); closePage(x) }} onCloseAll={closeAll} alone={!!alone} onPick={(id) => { setSeek((n) => n + 1); choose(id) }} onClose={close} onNew={() => run('new')} onMove={move} onMenu={menuOf} /> : <h1>shellBay</h1>}
          {!alone && (
            <div className="title-tools">
              {age?.old && <button className="finish" title={`Your sessions still run on version ${age.version}. Restart them on the new version.`} onClick={() => setRenewing(true)}>Finish the update</button>}
              {update && <button className="tool update" aria-label={`Update to ${update.version}`} title={`${update.failed ? 'It could not be installed. Try again. ' : ''}Update to ${update.version}. Your sessions keep running.`} onClick={toUpdate}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" /></svg></button>}
              <Bell news={news} onUpdate={toUpdate} onAgents={() => { showPage('settings'); requestAnimationFrame(() => document.getElementById('agent-updates')?.scrollIntoView({ block: 'start' })) }} onPick={(n) => { const c = n.outside && outside.find((x) => x.chatId === n.id); if (c) watch(c); else if (list.some((s) => s.id === n.id)) choose(n.id); else setToast({ text: 'That session was closed' }) }} />
              <button className="tool" aria-label="Support shellBay" title="Support shellBay" onClick={() => setSupport(true)}><Heart /></button>
              <button className="tool gear" aria-label="Settings" title="Settings" aria-pressed={page === 'settings'} onClick={() => showPage('settings')}>{PAGES.settings.icon}</button>
            </div>
          )}
          {(alone || project) && <button className="put-back" title="Closes this window and shows this in the main one again. Dragging the window onto the list there does the same" onClick={() => bay.window('close')}>Put back</button>}
          <WindowButtons />
        </header>
        {now && !page && (
          <div className="address">
            <span title={now.cwd}>{now.cwd}</span>
            {busy && <em title={`The session and everything it started: ${busy.processes} ${busy.processes === 1 ? 'program' : 'programs'}`}>{busyText(busy)}</em>}
            {now && !now.engine && now.engineOk && !away && <button className="read" title="Close the terminal and go on with this chat as messages" onClick={() => void bay.ask('mode', { id: now.id, engine: true }).catch((e: Error) => setToast({ text: e.message }))}><svg viewBox="0 0 16 16" aria-hidden><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /></svg>Back to chat</button>}
            {asChat.can(now) && !away && <button className="read" title={chatting ? 'Show what the agent draws in its terminal' : 'Show messages and a box to type in'} onClick={() => { setHelper(null); asChat.set(now, !chatting) }}>{chatting ? <><svg viewBox="0 0 16 16" aria-hidden><rect x="1.5" y="2.5" width="13" height="9" rx="1.5" /><path d="M5.5 14h5M8 11.5V14" /></svg>Terminal</> : <><svg viewBox="0 0 16 16" aria-hidden><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /></svg>Chat</>}</button>}
            {host && !ended && <button className="open" onClick={() => bay.openLink(now.url!)}>Open {host}</button>}
            {!away && !now.remote && <button className={`icon show-files ${files ? 'on' : ''}`} aria-pressed={files} onClick={() => setFiles(!files)} aria-label="Files" title={files ? 'Hide files' : work.waiting ? `Show files. ${work.waiting} to look at` : 'Show files'}>{!files && work.waiting > 0 && <i className="count">{work.waiting}</i>}<svg viewBox="0 0 16 16" aria-hidden><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M10 2.5v11" /></svg></button>}
          </div>
        )}
        {!page && now?.asked && isAgent(now) && (!chatting || !!reads) && <Asked key={now.id} text={now.asked} working={['working', 'quiet', 'needs-you'].includes(now.status) && !ended} />}
        {!page && now && isAgent(now) && !chatting && <Waiting id={now.id} name={agentName(now)} onChat={() => asChat.set(now, true)} />}
        {link === 'lost' && epoch > 0 && <div className="banner" role="alert">Connecting to your sessions again</div>}
        {link === 'version' && <div className="banner" role="alert">Your sessions are held by another version of shellBay. {linkText} <button onClick={() => bay.restartKeeper()}>End them and continue</button></div>}
        {!history && <div className="banner" role="alert">Past sessions cannot be read or saved right now. {historyText} Your open sessions are not affected.</div>}
        {!saving && <div className="banner" role="alert">The session list cannot be saved. Check that the disk is not full.</div>}
        {now && ended && !away && !page && busyWith !== now.id && (
          <div className="banner">
            {now.remote?.lost ? `Disconnected from ${now.remote.host}.${now.remote.chat && now.started ? '' : ' What ran there may have stopped.'}` : now.interrupted ? 'This session was interrupted.' : now.exitCode ? `This stopped with code ${now.exitCode}.` : 'This session has ended.'}{goesOn(now) && (chatting ? ' Send a message to continue.' : ' Press a key to continue.')}
            <button onClick={() => void reopen(now)}>{now.remote?.lost ? 'Reconnect' : (isAgent(now) || now.remote?.chat) && now.started ? 'Continue the chat' : 'Run again'}</button>
          </div>
        )}
        {pages.includes('watch') && watching && (
          <div className="history" hidden={page !== 'watch'}>
            <Reading key={watching.chatId} agent={watching.agent} chatId={watching.chatId} title={watching.title} live={page === 'watch'}>
              <button className="main" disabled={busyWith === watching.chatId} onClick={() => void resume(watching)}>Move it here</button>
            </Reading>
          </div>
        )}
        {atHome !== null && <Home hidden={!atHome} places={places} cut={offered} onCut={() => setOpen({ t: 'cut' })} onReopenAll={() => void settleCut(offered, offered)} opening={busyWith} onPick={choose} onWatch={watch} onShow={(t) => showWindow(t.pid)} onOpen={openPast} onOpenAll={(l) => void openAll(l)} onMore={showMore} onGather={() => setOpen({ t: 'gather' })} onNew={newIn} onProject={showProject} onFindProject={() => void findProject()} />}
        {pages.includes('project') && shownProject && <Project key={`${shownProject.root} ${shownProject.folder}`.toLowerCase()} onReview={(f) => showChanges(f, shownProject.name, 'project')} hidden={page !== 'project'} of={shownProject} place={places.find((x) => x.key === shownProject.root.toLowerCase()) ?? null} programs={programs.get(shownProject.root.toLowerCase()) ?? []} onPrograms={lookAgain} onProgram={showProgram} installed={installed} opening={busyWith} onStart={(command, folder, account) => create(command, folder, undefined, account)} onNew={newIn} onPick={choose} onWatch={watch} onShow={(t) => showWindow(t.pid)} onOpen={openPast} onMore={showMore} cut={cutIn(shownProject.root)} onCut={() => setOpen({ t: 'cut', root: shownProject.root })} onReopenAll={() => { const l = cutIn(shownProject.root); void settleCut(l, l) }} onGather={() => setOpen({ t: 'gather', root: shownProject.root })} onError={(text) => setToast({ text })} />}
        {pages.includes('program') && shownProgram && <ProgramPage key={shownProgram.began + shownProgram.pid} of={shownProgram} running={(programs.get(shownProgram.root.toLowerCase()) ?? []).find((x) => x.pid === shownProgram.pid && x.began === shownProgram.began) ?? null} hidden={page !== 'program'} onChange={lookAgain} onError={(text) => setToast({ text })} />}
        {pages.includes('search') && <Search hidden={page !== 'search'} sites={QUICK_ASK ? SITES : []} onAsk={(site, text) => askSite(site as Site, text)} places={places} commands={commands} onPick={choose} onWatch={watch} onShow={(t) => showWindow(t.pid)} onOpen={openPast} onMore={showMore} onProject={showProject} onClose={() => setPage(null)} />}
        {pages.includes('settings') && <Settings hidden={page !== 'settings'} info={info} fontSize={fontSize} onFont={(by) => setFontSize((n) => font0(n + by))} update={update} onRenew={() => setRenewing(true)} onError={(text) => setToast({ text })} onStorage={() => showPage('storage')} onSupport={() => setSupport(true)} />}
        {pages.includes('ask') && <Ask hidden={page !== 'ask'} asked={question} onError={(text) => setToast({ text })} />}
        {pages.includes('storage') && <Storage hidden={page !== 'storage'} onDone={(text) => setToast({ text })} />}
        {pages.includes('live') && <Live programs={[...programs.values()].flat()} onPrograms={lookAgain} onProgram={showProgram} hidden={page !== 'live'} sessions={sessions} chats={[...outside, ...(recent ?? [])]} opening={busyWith} onPick={choose} onResume={(c) => void resume(c)} onWhich={(title, folder) => setOpen({ t: 'which', title, folder })} onNew={(folder) => setOpen({ t: 'new', folder })} onError={(text) => setToast({ text })} />}
        {pages.includes('schedule') && <Schedule hidden={page !== 'schedule'} folder={now && !now.remote ? now.cwd : lastFolder.current} known={knownProjects} onSession={(id) => { const s = everything.find((x) => x.id === id); if (s) s.open ? choose(s.id) : void reopen(s); return !!s }} onError={(text) => setToast({ text })} />}
        {pages.includes('servers') && <Servers hidden={page !== 'servers'} tunnels={tunnels} used={[...new Set(everything.flatMap((s) => (s.remote ? [s.remote.host] : [])))]} onNew={(server) => setOpen({ t: 'new', folder: lastFolder.current, server })} onPick={setPicked} onError={(text) => setToast({ text })} />}
        {pages.includes('history') && <History hidden={page !== 'history'} project={project} from={from} openNow={new Set(everything.filter((s) => s.open).flatMap((s) => [s.id, s.chatId ?? '']))} opening={busyWith} onOpen={openPast} onOpenAll={(items) => void openAll(items)} onError={(text) => setToast({ text })} />}
        {page === 'changes' && changes && <Review key={changes.of} of={changes.of} back="Close" onClose={() => { closePage('changes'); if (changes.from) showPage(changes.from) }} />}
        {page ? null
          : away ? <div className="empty"><p>This session is in a separate window.</p><span><button onClick={() => bay.popOut(now.id)}>Show it</button> <button onClick={() => bay.putBack(`session=${now.id}`)}>Put it back here</button></span></div>
          : now ? <div className={`work ${telling ? 'telling' : ''}`} onDragOver={tell} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setTelling(false) }} onDrop={told}>{telling && <p className="tell">Drop here to tell this agent about that session</p>}{reads && now.chatId ? <Reading key={reads.id} agent={now.agent} chatId={now.agent === 'codex' ? reads.id : now.chatId} helper={now.agent === 'codex' ? undefined : reads.id} title={reads.title || reads.kind} live={helpers?.[now.id]?.find((h) => h.id === reads.id)?.state === 'working'} onFile={(f) => bay.openFile(now.id, f)}><button onClick={() => setHelper(null)}>Back to the session</button></Reading> : <div className="stage"><Terminal key={`${now.id} ${now.engine ? 'engine' : 'terminal'}` /* it attaches again when a chat moves to its terminal */} session={now} epoch={epoch} fontSize={fontSize} build={info.build} loading={busyWith === now.id} off={ended || link === 'lost'} behind={chatting} onWake={() => { if (goesOn(now) && busyWith !== now.id) void reopen(now) }} />{chatting && <Chat known={knownProjects} key={`chat ${now.id}`} session={now} branch={work.view?.branch ?? null} starting={busyWith === now.id} lost={link === 'lost'} onWake={goesOn(now) ? () => { if (busyWith !== now.id) void reopen(now) } : null} onTerminal={() => asChat.set(now, false)} onSide={sideChat(now)} onFork={fork(now)} onOffer={offer(now)} onRewind={rewind(now)} onError={(text) => setToast({ text })} onReview={() => showChanges(now.id, now.cwd.split(/[\\/]/).pop() ?? '', null)} helping={{ working: (helpers?.[now.id] ?? []).filter((h) => h.state === 'working').length, onOpen: () => openHelper(now, null) }} onUsage={() => { setFiles(true); turnTo('usage') }} others={others} />}</div>}{files && !now.remote && <FilesPanel onTerminal={() => asChat.set(now, false)} opened={everything.filter((x) => x.openedBy === now.id && x.open)} onOpen={(id) => { setSeek((n) => n + 1); choose(id) }} account={who} session={now} files={work} busy={busy} programs={programs.get(projectKey(now)) ?? []} onPrograms={lookAgain} onProgram={showProgram} tab={tab} onTab={turnTo} helpers={helpers && (helpers[now.id] ?? [])} helper={reads?.id ?? null} onHelper={(h) => openHelper(now, h)} onClose={() => setFiles(false)} onReview={() => showChanges(now.id, now.cwd.split(/[\\/]/).pop() ?? '', null)} onError={(text) => setToast({ text })} />}</div>
          : epoch && projects.length && !project ? <div className="empty"><p>Your open projects are in their own windows.</p><button className="main" onClick={() => run('new')}>New session</button></div>
          : epoch && !alone ? null
          : <div className="empty"><i className="spin" /><p>{linkText || 'Getting your sessions'}</p></div>}
      </main>
      {menu && <Menu name={menu.name} x={menu.x} y={menu.y} onClose={() => setMenu(null)}>{menu.items.map(([name, go]) => <button key={name} role="menuitem" onClick={() => { setMenu(null); go() }}>{name}</button>)}</Menu>}
      {rewinding && <RewindDialog r={rewinding.r} name={agentName(rewinding.s)} onClose={() => setRewinding(null)} onGo={() => { const { s, r } = rewinding; setRewinding(null); void goBack(s, r) }} />}
      {renewing && age && <Renew version={age.version} sessions={list} onClose={() => setRenewing(false)} onRestart={() => { setRenewing(false); setAge(null); renewed.current = { ids: list.filter((s) => s.endedAt === null && !s.remote && (s.agent === 'shell' || (isAgent(s) && !!s.chatId))).map((s) => s.id), gone: false }; bay.renewKeeper() }} />}
        {support && <Support onClose={() => setSupport(false)} />}
      {open?.t === 'gather' && <Gather chats={open.root ? outside.filter((c) => c.projectRoot.toLowerCase() === open.root!.toLowerCase()) : outside} onMove={(l, tidy) => { setOpen(null); void gather(l, tidy) }} onClose={() => setOpen(null)} />}
      {open?.t === 'cut' && <Cut all={cutIn(open.root)} onOpen={(w) => void settleCut(w, cutIn(open.root))} onDrop={() => void settleCut([], cutIn(open.root))} onClose={() => setOpen(null)} />}
      {open?.t === 'new' && <NewSession key={open.folder} folder={open.folder} known={knownProjects} kind={open.kind} server={open.server} installed={installed} onStart={create} onClose={() => setOpen(null)} />}
      {dragged && <div className={`zone top ${dragged.inside ? 'inside' : ''}`} style={{ left: zone }}>Or here</div>}
      {dragged && <div className={`zone ${dragged.inside ? 'inside' : ''}`} style={{ width: zone }}>{dragged.own ? 'Drop here to put it back' : 'Drop here to continue it in shellBay'}</div>}
      <Prompts open={open} set={setOpen} chats={[...outside, ...(recent ?? [])]} onResume={(c) => void resume(c)} onClose={(s) => close(s, true)} onCloseAll={(name, l) => closeAll(name, l, true)} onReopen={(s) => void reopen(s, { confirm: true })}
        onShell={() => setOpen({ t: 'new', folder: near0(), kind: 'PowerShell' })} />
      <TextMenu />
      {toast && <div className="toast" role="status">{toast.text}{toast.undo && <button onClick={toast.undo}>Undo</button>}</div>}
    </div>
  )
}
