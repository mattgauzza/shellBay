import { useSyncExternalStore } from 'react'
import type { AgentUpdate, Bay, BrowserState, Event, KnownPlan, Tunnel } from '../shared/bridge.ts'
import type { Session, Status } from '../shared/types.ts'
import { engineHeard, engineAgain } from './engine.ts'

declare global {
  const bay: Bay
}

export type State = {
  sessions: Session[]
  popped: string[]
  /** Projects that have their own window. */
  projects: string[]
  link: 'ready' | 'lost' | 'version'
  linkText: string
  saving: boolean
  /** A newer version that is ready. */
  update: { version: string; failed?: string } | null
  /** Agents installed with npm, and the newest version of each. */
  agents: AgentUpdate[]
  tunnels: Tunnel[]
  /** The plan limits of each agent account, which every chat shares. */
  plans: KnownPlan[]
  /** False when past sessions cannot be read or saved. */
  history: boolean
  historyText: string
  /** Goes up each time the keeper is connected again, so terminals ask for their screen again. */
  epoch: number
  /** A folder that was opened from Explorer, and the project it is in. */
  asked: { folder: string; root: string } | null
  /** The Browser tab setting, and what the tab shows. */
  browserOn: boolean
  browser: BrowserState | null
}
let state: State = { sessions: [], popped: [], projects: [], link: 'lost', linkText: '', saving: true, update: null, agents: [], tunnels: [], plans: [], history: true, historyText: '', epoch: 0, asked: null, browserOn: false, browser: null }
const changed = new Set<() => void>(), output = new Map<string, (e: Event) => void>()
let onShow: (id: string) => void = () => {}
export type Dragged = Extract<Event, { t: 'drag' | 'drop' }>
let onDrag: (e: Dragged) => void = () => {}
export const whenDragged = (f: (e: Dragged) => void) => { onDrag = f }
const past = new Set<(e: Event) => void>()
export const whenHistory = (f: (e: Event) => void) => { past.add(f); return () => void past.delete(f) }
const set = (s: Partial<State>) => {
  state = { ...state, ...s }
  for (const f of changed) f()
}

bay.onEvent((e) => {
  switch (e.t) {
    case 'snapshot':
    case 'data': output.get(e.id)?.(e); break
    case 'engine': engineHeard(e.id, e.e, e.n); break
    case 'sessions': engineAgain(); set({ sessions: e.sessions, popped: e.popped, projects: e.projects, link: 'ready', epoch: state.epoch + 1 }); break
    case 'session': {
      const at = state.sessions.findIndex((s) => s.id === e.session.id)
      set({ sessions: at < 0 ? [...state.sessions, e.session] : state.sessions.with(at, e.session) })
      break
    }
    case 'gone': set({ sessions: state.sessions.filter((s) => s.id !== e.id) }); break
    case 'popped': set({ popped: e.popped, projects: e.projects }); break
    case 'link': set({ link: e.state, linkText: e.text ?? '' }); break
    case 'tunnels': set({ tunnels: e.tunnels }); break
    case 'plans': set({ plans: e.plans }); break
    case 'saving': set({ saving: e.ok }); break
    case 'agents': set({ agents: e.list }); break
    case 'browser': set({ browser: e }); break
    case 'browserOn': set({ browserOn: e.on }); break
    case 'update': set({ update: { version: e.version, failed: e.failed } }); break
    case 'history': set({ history: e.ok, historyText: e.text ? `${e.text}.` : '' }); break
    case 'reading':
    case 'changed': for (const f of past) f(e); break
    case 'folder': set({ asked: { folder: e.folder, root: e.root } }); break
    case 'show': onShow(e.id); break
    case 'drag':
    case 'drop': onDrag(e)
  }
})
bay.ready()
void bay.browserSetting().then((on) => set({ browserOn: on === true }), () => {})
void bay.browserState().then((b) => set({ browser: b }), () => {})
/** Turns the Browser tab on or off. Gives what went wrong, if anything. */
export async function setBrowserOn(on: boolean): Promise<string> {
  const r = await bay.browserSetting(on)
  if (typeof r === 'object') return r.error
  set({ browserOn: r })
  return ''
}

const subscribe = (f: () => void) => {
  changed.add(f)
  return () => void changed.delete(f)
}
export const answered = () => set({ asked: null })
export const current = () => state
export const useStore = () => useSyncExternalStore(subscribe, current)
export const whenShown = (f: (id: string) => void) => { onShow = f }
/** One terminal listens to one session's output. */
export function listen(id: string, f: (e: Event) => void) {
  output.set(id, f)
  return () => { if (output.get(id) === f) output.delete(id) }
}

export const projectKey = (s: Session) => s.projectRoot.toLowerCase()
export type Group = { root: string; name: string; sessions: Session[] }
export function grouped(sessions: Session[]): Group[] {
  const groups = new Map<string, Group>()
  for (const s of sessions.filter((x) => x.open).sort((a, b) => a.order - b.order)) {
    const key = projectKey(s), g = groups.get(key) ?? { root: s.projectRoot, name: s.project, sessions: [] }
    g.sessions.push(s)
    groups.set(key, g)
  }
  return [...groups.values()]
}
export const closedOnes = (sessions: Session[]) => sessions.filter((s) => !s.open).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))

const WORDS: Record<Status, string> = { 'needs-you': 'Needs you', working: 'Working', running: 'Running', quiet: 'Quiet', done: 'Done', idle: 'Idle', ended: 'Ended', asleep: 'Asleep' }
/** "at 3:45 PM", with the day when that is not today. */
const when = (t: number) => {
  const d = new Date(t), today = d.toDateString() === new Date().toDateString()
  return `${today ? '' : `${d.toLocaleDateString(undefined, { weekday: 'short' })} `}at ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
}
export function statusText(s: Session): string {
  if (s.resumesAt && s.status !== 'ended' && s.status !== 'working') return `Continues ${when(s.resumesAt)}`
  if (s.status === 'quiet') {
    const m = s.quietSince ? Math.floor((Date.now() - s.quietSince) / 60_000) : 0
    return s.weak ? 'Quiet, may need you' : m < 1 ? 'Quiet' : m < 60 ? `Quiet ${m} min` : `Quiet ${Math.floor(m / 60)} h`
  }
  if (s.status === 'ended' && s.remote?.lost) return 'Disconnected'
  if (s.status === 'ended') return s.interrupted ? 'Interrupted' : s.exitCode ? `Ended with code ${s.exitCode}` : 'Ended'
  return WORDS[s.status] ?? 'Ended' // one a newer keeper knows
}
const NAMES = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', shell: 'PowerShell', command: 'Command' }
/** With the account, when it is not the default one. */
/** Other agents that are offered when they are on this PC. They run as a command, so shellBay can't follow them as closely. */
export const OTHER_AGENTS = [['agy', 'Antigravity'], ['gemini', 'Gemini'], ['opencode', 'OpenCode'], ['aider', 'Aider'], ['qwen', 'Qwen'], ['cursor-agent', 'Cursor'], ['crush', 'Crush'], ['kimi', 'Kimi'], ['droid', 'Droid'], ['auggie', 'Auggie']] as const
export const agentName = (s: { agent: Session['agent']; account?: string | null }) => NAMES[s.agent] + (s.account ? ` ${s.account}` : '')
/** The agent's name, or the command itself. */
export const whatRuns = (s: Session) => s.remote ? `${s.command && s.command !== s.title ? `${s.command} on` : 'On'} ${s.remote.host}` : (s.agent === 'command' && s.command !== s.title ? s.command : agentName(s))
export const isAgent = (s: { agent: Session['agent'] }) => s.agent !== 'shell' && s.agent !== 'command'
