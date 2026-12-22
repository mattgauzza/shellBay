// What an agent that runs as an engine has said, folded into what its chat shows.
import { useEffect, useSyncExternalStore } from 'react'
import type { EngineChoice, EngineEvent } from '../shared/types.ts'

export type Step = { n: string; tool: string; about: string; out?: string; failed?: boolean; done: boolean }
export type AskCard = { ask: string; tool: string; about: string; input: unknown; always: boolean }
export type Choices = { models: EngineChoice[]; modes: string[]; commands: { name: string; about: string; hint: string }[] }
export type Now = { model: string; effort: string; mode: string }
export type Files = { path: string; diff: string }[]
export type Engine = {
  /** What it has written in this turn. */ reply: string
  steps: Step[]; /** The step it runs now. */ step: Step | null; asks: AskCard[]; files: Files
  choices: Choices | null; now: Now | null; working: boolean; plan: unknown
  /** Why the last turn failed. */ failed: string | null
  /** A change it would not make, such as a mode it was not started to allow. A new one each time. */ refused?: { why: string } | null
}
const EMPTY: Engine = { reply: '', steps: [], step: null, asks: [], files: [], choices: null, now: null, working: false, plan: null, failed: null }

/** One event more. */
export function fold(was: Engine, e: EngineEvent): Engine {
  switch (e.k) {
    case 'turn': return { ...was, reply: '', steps: [], step: null, files: [], working: true, failed: null }
    case 'text': return { ...was, reply: was.reply + e.d }
    // what it wrote after its last step is its reply. What came before was said along the way, and the saved chat shows it
    case 'step': { const step = { n: e.n, tool: e.tool, about: e.about, done: false }; return { ...was, reply: '', steps: [...was.steps, step], step } }
    case 'stepEnd': return { ...was, steps: was.steps.map((s) => (s.n === e.n ? { ...s, out: e.out, failed: e.failed, done: true } : s)), step: was.step?.n === e.n ? null : was.step }
    case 'file': return { ...was, files: [...was.files, { path: e.path, diff: e.diff }] }
    case 'ask': return { ...was, asks: [...was.asks.filter((a) => a.ask !== e.ask), { ask: e.ask, tool: e.tool, about: e.about, input: e.input, always: e.always }] }
    case 'asked': return { ...was, asks: was.asks.filter((a) => a.ask !== e.ask) }
    case 'turnEnd': return { ...was, working: false, step: null, asks: [], failed: e.failed }
    case 'choices': return { ...was, choices: { models: e.models, modes: e.modes, commands: e.commands ?? [] } }
    case 'now': return { ...was, now: { model: e.model, effort: e.effort, mode: e.mode } }
    case 'plan': return { ...was, plan: e.items }
    case 'refused': return { ...was, refused: { why: e.why } }
    // an engine that ended has written its chat down: what it said shows from there
    case 'exit': return { ...was, reply: '', working: false, step: null, asks: [] }
    default: return was
  }
}

/** Each session's state, and the last event it took. Null "n" while its backlog is being loaded. */
const all = new Map<string, { e: Engine; n: number | null; early: [EngineEvent, number][] }>(), heard = new Set<() => void>()
let version = 0
const changed = () => { version++; heard.forEach((f) => f()) }
const subscribe = (f: () => void) => { heard.add(f); return () => void heard.delete(f) }

export function engineHeard(id: string, e: EngineEvent, n: number) {
  const s = all.get(id)
  if (!s) return // nothing shows it, and it loads everything when something does
  if (s.n === null) { s.early.push([e, n]); return }
  if (n <= s.n) return
  all.set(id, { ...s, e: fold(s.e, e), n })
  changed()
}
/** The keeper is connected again, so every engine is loaded again. */
export function engineAgain() { const ids = [...all.keys()]; all.clear(); ids.forEach(load); changed() }

function load(id: string) {
  all.set(id, { e: EMPTY, n: null, early: [] })
  bay.ask('attach', { id }).then((r: { engine?: EngineEvent[]; n?: number } | null) => {
    const s = all.get(id)
    if (!s || s.n !== null) return
    const n = r?.n ?? 0, e = (r?.engine ?? []).reduce(fold, EMPTY)
    all.set(id, { e: s.early.filter(([, m]) => m > n).reduce((x, [ev]) => fold(x, ev), e), n: Math.max(n, ...s.early.map(([, m]) => m)), early: [] })
    changed()
  }, () => { all.set(id, { e: EMPTY, n: 0, early: [] }); changed() })
}

/** What the engine of a session has said. Null for a session that is not one. */
export function useEngine(id: string | null): Engine {
  useSyncExternalStore(subscribe, () => version)
  useEffect(() => { if (id && !all.has(id)) load(id) }, [id])
  return (id && all.get(id)?.e) || EMPTY
}

const whole = (t: string) => t.replace(/\s+/g, ' ').trim()
/** Words only: without markdown's marks, which one copy can have and the other not. */
const plain = (t: string) => whole(t.replace(/^\s{0,3}(#{1,6}|[-*+]|>)\s+/gm, '').replace(/[*_`~]/g, ''))
/** Whether a reply that was just written still needs showing: until the saved chat ends with its last message. */
export function stillLive(draft: string, savedLast: string): boolean {
  const last = draft.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).at(-1) ?? ''
  // the saved chat may keep it with or without its markdown, and its last paragraph can be anywhere in it
  return !!last && !plain(savedLast).includes(plain(last).slice(0, 60))
}
