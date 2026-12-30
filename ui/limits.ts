// Each agent's plan limits in one shape, read from where that agent gives them: Claude's status line, Codex's log, Copilot's screen.
import type { KnownPlan } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'

export type Limit = { name: string; /** Percent used. */ used: number; /** When it starts over, in milliseconds. */ resets: number | null; /** How many of how many, when that is what it counts. */ count?: string; /** When it started over, if nothing was heard since. */ over?: number }
type ClaudeLimits = Record<string, { used_percentage?: number; resets_at?: number | null } | null> | null
type CodexLimits = { minutes: number; used: number; resets: number | null }[] | null
export type Plan = { used: number; count: string } | null

const CLAUDE_NAMES: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'Weekly · all models', seven_day_opus: 'Weekly · Opus', seven_day_sonnet: 'Weekly · Sonnet', seven_day_fable: 'Weekly · Fable' }
/** "seven_day_oauth_apps" as "Weekly · oauth apps", for a limit with no name here yet. */
export const limitName = (k: string) => CLAUDE_NAMES[k] ?? k.replace(/^five_hour/, '5-hour').replace(/^seven_day/, 'Weekly').replace(/_/g, ' ').replace(/^(\S+) /, '$1 · ')
const span = (m: number) => (m === 300 ? '5-hour limit' : m === 10080 ? 'Weekly limit' : m % 1440 === 0 ? `${m / 1440}-day limit` : m % 60 === 0 ? `${m / 60}-hour limit` : `${m}-minute limit`)

const fromStatusLine = (claude: ClaudeLimits, name: (k: string) => string): Limit[] => Object.entries(claude ?? {}).flatMap(([k, v]) => (v && typeof v.used_percentage === 'number' ? [{ name: name(k), used: v.used_percentage, resets: v.resets_at ? v.resets_at * 1000 : null }] : []))
export function limitsOf(agent: Session['agent'], claude: ClaudeLimits, codex: CodexLimits, plan: Plan): Limit[] {
  if (agent === 'claude') return fromStatusLine(claude, limitName)
  // an engine reports Codex's limits too, in the shape Claude's status line has
  if (agent === 'codex') return codex?.length ? codex.map((l) => ({ name: span(l.minutes), used: l.used, resets: l.resets })) : fromStatusLine(claude, (k) => (k === 'five_hour' ? span(300) : k === 'seven_day' ? span(10080) : limitName(k)))
  if (agent === 'copilot' && plan) return [{ name: 'Premium requests this month', used: plan.used, resets: null, count: plan.count }]
  return []
}

/** The shared record of a chat's own account. A chat on a server has an account of its own there, so it has none. */
export const planOf = (plans: KnownPlan[], s: Pick<Session, 'agent' | 'account' | 'remote'>) => (s.remote ? undefined : plans.find((p) => p.agent === s.agent && p.account === (s.account ?? null)))
/** The limits in it as they are now: one whose time came since it was heard has started over. */
export const limitsNow = (p: KnownPlan, now = Date.now()): Limit[] => limitsOf(p.agent, p.limits, null, null).map((l) => (l.resets && l.resets <= now ? { name: l.name, used: 0, resets: null, over: l.resets } : l))
