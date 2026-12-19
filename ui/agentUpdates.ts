import type { AgentUpdate } from '../shared/bridge.ts'

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot' }
/** How the agent is called, from the name of its command. */
export const nameOf = (agent: string) => NAMES[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1)
/** Whether b is a later version than a. A test version does not count. */
export function newer(a: string, b: string) {
  if (b.includes('-')) return false
  const parts = (v: string) => v.split(/[.+-]/).slice(0, 3).map((p) => Number.parseInt(p, 10) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) if ((y[i] ?? 0) !== (x[i] ?? 0)) return (y[i] ?? 0) > (x[i] ?? 0)
  return false
}
/** The agents that have a newer version out. */
export const outdated = (list: AgentUpdate[]) => list.filter((a) => a.latest && newer(a.version, a.latest))
