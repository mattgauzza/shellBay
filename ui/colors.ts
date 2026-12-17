// A color for each project and each agent. The person can change them, and every window follows.
import { useSyncExternalStore } from 'react'

const PROJECTS = 'project colors', AGENTS = 'agent colors', MOST = 500
/** What can be picked. None of them says how a session is doing. The first six are given to projects by themselves. */
export const PALETTE: [color: string, name: string][] = [
  ['#7fd0c5', 'Teal'], ['#b9a7e8', 'Violet'], ['#d9c08a', 'Sand'], ['#e3a0b4', 'Rose'], ['#a9c78f', 'Sage'], ['#c9b3a0', 'Clay'],
  ['#8fb4e8', 'Sky'], ['#de7c5a', 'Coral'], ['#b48ef0', 'Purple'], ['#5cc9a7', 'Mint'], ['#c5cf6b', 'Lime'], ['#a8b8c2', 'Gray']
]
const GIVEN = PALETTE.slice(0, 6).map((p) => p[0])
export const AGENT_COLORS: Record<string, string> = { claude: '#de7c5a', codex: '#5cc9a7', copilot: '#b48ef0' }

type Colors = Record<string, string>
const read = (name: string): Colors => { try { const all = JSON.parse(localStorage.getItem(name) ?? '{}'); return Object.fromEntries(Object.entries(all).filter(([, c]) => /^#[0-9a-f]{6}$/i.test(String(c)))) as Colors } catch { return {} } }
const save = (name: string, all: Colors) => localStorage.setItem(name, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-MOST))))

let version = 0
const heard = new Set<() => void>()
function changed() {
  version++
  for (const [agent, c] of Object.entries({ ...AGENT_COLORS, ...read(AGENTS) })) document.documentElement.style.setProperty(`--${agent}`, c)
  heard.forEach((f) => f())
}
/** Sets the agents' colors, and follows what another window changes. */
export function startColors() {
  changed()
  addEventListener('storage', (e) => { if (e.key === PROJECTS || e.key === AGENTS) changed() })
}
/** Draws again when a color changes. */
export const useColors = () => useSyncExternalStore((f) => { heard.add(f); return () => heard.delete(f) }, () => version)

/** The color of each of these projects. One that has none gets one that the others here have least, and keeps it. */
export function colorsOf(keys: string[]): Map<string, string> {
  const all = read(PROJECTS), here = [...new Set(keys)], fresh = here.filter((k) => !all[k])
  for (const k of fresh) {
    const first = [...k].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % GIVEN.length, used = (c: string) => here.filter((x) => all[x] === c).length
    all[k] = GIVEN.map((_, i) => GIVEN[(first + i) % GIVEN.length]).reduce((best, c) => (used(c) < used(best) ? c : best))
  }
  if (fresh.length) save(PROJECTS, all)
  return new Map(here.map((k) => [k, all[k]]))
}
/** Without a color it gets one by itself again. */
export function setProjectColor(key: string, color: string | null) { const { [key]: _, ...rest } = read(PROJECTS); save(PROJECTS, color ? { ...rest, [key]: color } : rest); changed() }
export const agentColor = (agent: string) => read(AGENTS)[agent] ?? AGENT_COLORS[agent]
export function setAgentColor(agent: string, color: string | null) { const { [agent]: _, ...rest } = read(AGENTS); save(AGENTS, color ? { ...rest, [agent]: color } : rest); changed() }

/** The class that gives what an agent is called its color. Nothing for a shell or a command. */
export const by = (agent: string | null | undefined) => (agent && agent in AGENT_COLORS ? `by by-${agent}` : undefined)

/** Letters that can be read on a color. */
export function inkOn(color: string) {
  const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(color.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 })
  return .2126 * r + .7152 * g + .0722 * b > .2 ? '#13202a' : '#ffffff'
}
