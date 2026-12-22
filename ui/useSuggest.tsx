// What can be put into a message while it is typed: commands and skills after "/", files and other sessions after "@", and the menu behind the plus.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Offer } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { commandsOf } from './commands.ts'
import { useEngine } from './engine.ts'
import { noteOf, type Told } from './note.ts'
import { asking, fitting, named } from './suggest.ts'

export type Kind = 'chat' | 'folder' | 'file' | 'command' | 'skill' | 'add' | 'mode' | 'model' | 'small' | 'plug'
export type Pick = { key: string; kind: Kind; label: string; about?: string; /** At the right, such as what is chosen now. */ side?: string; /** The heading it is under. */ group?: string; on?: boolean; run(): void; /** Goes into a folder. */ deeper?(): void }
export type Other = { told: Told; project: string }

const FRESH_MS = 5 * 60_000
/** What each agent said it has, by agent, account and folder. Asking takes it a second. */
const asked = new Map<string, { at: number; offers: Offer[] }>()
function useOffers(s: Session, wanted: boolean) {
  const key = [s.agent, s.account ?? '', s.cwd].join('\n'), [, again] = useState(0), [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!wanted || s.remote || Date.now() - (asked.get(key)?.at ?? 0) < FRESH_MS) return
    let off = false
    setBusy(true)
    void bay.offers(s.id).catch(() => null).then((l) => { if (l) asked.set(key, { at: Date.now(), offers: l }); if (!off) { setBusy(false); again((n) => n + 1) } })
    return () => { off = true; setBusy(false) }
  }, [wanted, key])
  return { offers: asked.get(key)?.offers, busy }
}

/** How Claude can ask before it acts, by what it calls it. */
export const MODES: Record<string, [name: string, about: string]> = {
  manual: ['Manual', 'It asks before it edits or runs something'],
  'accept edits': ['Accept edits', 'It edits files without asking'],
  plan: ['Plan', 'It only reads, and makes a plan'],
  auto: ['Auto', 'It decides itself what needs a question'],
  'bypass permissions': ['Bypass permissions', 'It never asks']
}
const last = (p: string) => p.split('/').at(-1)!, above = (p: string) => p.split('/').slice(0, -1).join('/')

type Props = {
  s: Session; draft: string; at: number; /** It is on and takes commands. */ ready: boolean; mode: string | null; model: string
  others(): Other[]
  /** Puts text in the place of a part of the message. */
  put(text: string, from: number, to: number): void
  /** Sends a command and leaves the message as it is. */
  send(command: string): void
  onMode(mode: string): void; onFiles(): void; onFolder(): void
  /** How hard it thinks now, when the agent said so. */
  effort?: string
}
/** Claude's effort levels, from the least to the most. */
export const EFFORTS: Record<string, [name: string, about: string]> = {
  low: ['Low effort', 'Answers fastest and thinks the least'],
  medium: ['Medium effort', 'Thinks enough for most work'],
  high: ['High effort', 'Thinks more before it acts'],
  xhigh: ['Extra high effort', 'Thinks a lot. Slower, and uses more of your limits'],
  max: ['Max effort', 'Thinks the most. Slowest, and uses the most of your limits']
}
export function useSuggest({ s, draft, at, ready, mode, model, effort, others, put, send, onMode, onFiles, onFolder }: Props) {
  const [menu, setMenu] = useState<'add' | 'modes' | 'effort' | null>(null), [gone, setGone] = useState<string | null>(null), [mark, setMark] = useState(0)
  const ask = asking(s.agent, draft, at), token = ask && `${ask.what}${ask.from}`
  // one that was closed stays closed until something else is asked for
  useEffect(() => { if (gone !== null && gone !== token) setGone(null) }, [token])
  const now = menu || !ask || gone === token ? null : ask, slash = now?.what === '/' || now?.what === '$'
  const { offers, busy } = useOffers(s, slash)

  const [found, setFound] = useState<{ path: string; folder: boolean }[] | null>(null), typed = now?.what === '@' ? now.text : null
  useEffect(() => {
    if (typed === null || s.remote) return setFound(null)
    let off = false
    const t = setTimeout(() => void bay.findFiles(s.id, typed).then((l) => { if (!off) setFound(l) }, () => { if (!off) setFound([]) }), typed ? 60 : 0)
    return () => { off = true; clearTimeout(t) }
  }, [typed, s.id])

  const engine = useEngine(s.engine ? s.id : null).choices
  const all = useMemo(() => {
    // as an engine it takes what it says it takes: Claude names its commands and skills, Codex's skills are its own
    if (s.engine) return s.agent === 'claude' ? { commands: [...(engine?.commands ?? [])].sort((a, b) => a.name.localeCompare(b.name)), skills: [] as Offer[] } : { commands: [] as Offer[], skills: (offers ?? []).filter((o) => !Object.hasOwn(commandsOf(s.agent), o.name) && !o.name.startsWith('_')) }
    const known = commandsOf(s.agent), said = new Map((offers ?? []).map((o) => [o.name, o]))
    const commands: Offer[] = [...Object.entries(known).map(([name, about]) => ({ name, about, hint: said.get(name)?.hint ?? '' })), ...(s.agent === 'copilot' ? (offers ?? []).filter((o) => o.hint !== 'skill') : [])].sort((a, b) => a.name.localeCompare(b.name))
    const skills = (offers ?? []).filter((o) => !Object.hasOwn(known, o.name) && (s.agent !== 'copilot' || o.hint === 'skill') && !o.name.startsWith('_'))
    return { commands, skills }
  }, [offers, s.agent, s.engine, engine])

  const list = ((): Pick[] | null => {
    const quick = (group?: string): Pick[] => !ready ? [] : [
      { key: 'model', kind: 'model', label: 'Model', side: model, group, run: () => send('/model') },
      { key: 'modes', kind: 'mode', label: 'Permission mode', side: mode ? MODES[mode]?.[0] : undefined, group, run: () => { if (s.agent === 'claude' && mode) { setMark(0); setMenu('modes') } else send('/permissions') } },
      // Codex picks how hard it thinks along with its model
      ...(s.agent === 'claude' || s.agent === 'codex' ? [{ key: 'effort', kind: 'model' as const, label: 'Effort', side: effort ? EFFORTS[effort]?.[0].replace(/ effort$/, '') ?? effort : undefined, group, run: () => { if (s.agent === 'claude') { setMark(0); setMenu('effort') } else send('/model') } }] : [])
    ]
    if (menu === 'effort') return Object.entries(EFFORTS).map(([e, [label, about]]) => ({ key: e, kind: 'model' as const, label, about, on: e === effort, group: 'How hard Claude thinks', run: () => send(`/effort ${e}`) }))
    if (menu === 'modes') return Object.entries(MODES).filter(([m]) => m !== 'bypass permissions' || m === mode || /bypass|--dangerously/.test(s.command)).map(([m, [label, about]]) => ({ key: m, kind: 'mode' as const, label, about, on: m === mode, group: 'Permission mode', run: () => onMode(m) }))
    if (menu === 'add') return [
      { key: 'files', kind: 'add', label: 'Add files or photos', side: 'Ctrl+U', run: onFiles },
      { key: 'folder', kind: 'folder', label: 'Add a folder', run: onFolder },
      ...(draft.trim() ? [] : [{ key: 'commands', kind: 'command' as const, label: 'Commands and skills', side: '/', run: () => put('/', 0, draft.length) }]),
      { key: 'mention', kind: 'chat', label: 'Files and other sessions', side: '@', run: () => put(`${/\S$/.test(draft.slice(0, at)) ? ' ' : ''}@`, at, at) },
      ...quick(),
      ...(ready ? [{ key: 'plugins', kind: 'plug' as const, label: 'Plugins', run: () => send(s.agent === 'codex' ? '/plugins' : '/plugin') }, { key: 'compact', kind: 'small' as const, label: 'Compact the chat', run: () => send('/compact') }] : [])
    ]
    if (!now) return null
    const { from } = now
    if (now.what === '@') {
      const t = now.text.toLowerCase(), chats = others().filter((o) => !t || `${o.told.title} ${o.project}`.toLowerCase().includes(t)).slice(0, t ? 5 : 3)
      return [
        ...chats.map(({ told, project }): Pick => ({ key: `chat ${told.chatId}`, kind: 'chat', label: told.title, about: project, run: () => void noteOf(told).then((n) => put(`${n} `, from, at)) })),
        ...(found ?? []).map(({ path, folder }): Pick => ({ key: path, kind: folder ? 'folder' : 'file', label: last(path), about: above(path), run: () => put(`${named(s.agent, folder ? `${path}/` : path)} `, from, at), ...(folder && !/\s/.test(path) && { deeper: () => put(`@${path}/`, from, at) }) }))
      ]
    }
    const dollar = now.what === '$', sign = s.agent === 'codex' ? '$' : '/'
    const of = (o: Offer, kind: 'command' | 'skill', group?: string): Pick => { const label = `${kind === 'skill' ? sign : '/'}${o.name}`; return { key: `${kind} ${o.name}`, kind, label, about: o.about, group, run: () => put(`${label} `, from, at) } }
    const tag = (l: Offer[], kind: 'command' | 'skill') => l.map((o) => ({ ...o, kind }))
    if (now.text) return fitting([...(dollar ? [] : tag(all.commands, 'command')), ...tag(all.skills, 'skill')], now.text).slice(0, 60).map((o) => of(o, o.kind))
    return [...(dollar ? [] : [...quick().map((p) => ({ ...p, run: () => { put('', 0, at); p.run() } })), ...all.commands.map((o) => of(o, 'command', 'Commands'))]), ...all.skills.map((o) => of(o, 'skill', 'Skills'))]
  })()

  const what = `${menu} ${now?.what} ${now?.text}`
  useEffect(() => setMark(0), [what])
  const shut = () => { if (menu) setMenu(null); else setGone(token) }
  const take = (p: Pick, deep = false) => { if (menu) setMenu(null); if (deep && p.deeper) p.deeper(); else p.run() }
  /** True when it used the key. */
  const keys = (e: KeyboardEvent): boolean => {
    if (!list) return false
    const p = list[Math.min(mark, list.length - 1)], step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key]
    if (e.key === 'Escape') shut()
    else if (!p) return false
    else if (step) setMark((m) => (Math.abs(step) === 1 ? (m + step + list.length) % list.length : Math.max(0, Math.min(list.length - 1, m + step))))
    else if (e.key === 'Tab' && !e.shiftKey) take(p, true)
    // a command that is written out is sent
    else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !(slash && p.label === draft.trim())) take(p)
    else return false
    e.preventDefault()
    return true
  }
  return { list, mark, setMark, take, shut, keys, open: setMenu, menu, wait: slash ? busy && !offers : typed !== null && found === null && !s.remote }
}
