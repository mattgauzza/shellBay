import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Session } from '../shared/types.ts'
import type { Engine } from './engine.ts'
import { EFFORTS, MODES } from './useSuggest.tsx'

/** How Codex names its permission profiles, and what each lets it do. Others show by their own name. */
const CODEX_MODES: Record<string, [name: string, about: string]> = {
  ':read-only': ['Read only', 'It reads, and asks before it changes anything'],
  ':workspace': ['Workspace', 'It works in this folder, and asks before anything outside it'],
  ':danger-full-access': ['Full access', 'It does anything without asking']
}
/** Modes Claude offers as an engine that its terminal does not cycle through. */
const ENGINE_ONLY: Record<string, [name: string, about: string]> = { 'dont ask': ["Don't ask", 'It does what is allowed, and is denied the rest without a question'] }
const words = (id: string) => { const t = id.replace(/^:/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1) }
const modeOf = (s: Session, id: string): [string, string] => (s.agent === 'codex' ? CODEX_MODES[id] : (MODES[id.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()] ?? ENGINE_ONLY[id.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()])) ?? [words(id), '']
const effortOf = (e: string): [string, string] => EFFORTS[e] ?? [`${words(e)} effort`, '']
const CHECK = <svg className="check" viewBox="0 0 16 16" aria-hidden><path d="M3.500 8.500l3 3 6-7" /></svg>

type Item = { key: string; name: string; about: string; on: boolean; pick(): void }
type Props = { s: Session; engine: Engine; disabled: boolean; modelName(m: string): string }

/** The model, how hard it thinks, and what it may do without asking, for an agent that runs as an engine. Each changes when the agent says it took the choice. */
export function EngineMenus({ s, engine: { choices, now }, disabled, modelName }: Props) {
  const [open, setOpen] = useState<'model' | 'mode' | null>(null), box = useRef<HTMLDivElement>(null)
  const model = choices && now ? choices.models.find((m) => m.id === now.model) ?? choices.models.find((m) => m.resolved === now.model) ?? null : null
  const set = (to: { model?: string; effort?: string; mode?: string }) => { setOpen(null); void bay.set(s.id, to) }
  const groups: { title?: string; items: Item[] }[] = !choices || !now ? [] : open === 'model' ? [
    { items: choices.models.map((m) => ({ key: m.id, name: m.name, about: m.about, on: m === model, pick: () => set({ model: m.id }) })) },
    ...(model?.efforts.length ? [{ title: 'Effort', items: model.efforts.map((e) => ({ key: e, name: effortOf(e)[0], about: effortOf(e)[1], on: e === now.effort, pick: () => set({ effort: e }) })) }] : [])
  ] : open === 'mode' ? [{ items: choices.modes.map((m) => ({ key: m, name: modeOf(s, m)[0], about: modeOf(s, m)[1], on: m === now.mode, pick: () => set({ mode: m }) })) }] : []
  const all = groups.flatMap((g) => g.items)
  const pick = useRef(all); pick.current = all
  useEffect(() => {
    if (!open) return
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(null); return }
      const n = Number(e.key)
      if (n >= 1 && n <= 9 && pick.current[n - 1] && !e.ctrlKey && !e.altKey) { e.preventDefault(); pick.current[n - 1].pick() }
    }
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(null) }
    addEventListener('keydown', keys, true); addEventListener('mousedown', away)
    return () => { removeEventListener('keydown', keys, true); removeEventListener('mousedown', away) }
  }, [open])
  // as tall as the room above it, and it scrolls when that is not enough
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { const m = menu.current; if (m && box.current) m.style.maxHeight = `${Math.max(160, box.current.getBoundingClientRect().top - 18)}px` }, [open])
  if (!choices || !now) return null
  let n = 0
  return (
    <div className="engine-menus" ref={box}>
      {open && <div className="engine-menu" role="menu" ref={menu}>{groups.map((g, i) => <div key={i} role="group" aria-label={g.title}>
        {i > 0 && <hr />}
        {g.title && <p>{g.title}</p>}
        {g.items.map((x) => { n++; return <button key={x.key} role="menuitemradio" aria-checked={x.on} onClick={x.pick}><kbd>{n <= 9 ? n : ''}</kbd><span>{x.name}{x.about && <small>{x.about}</small>}</span>{x.on && CHECK}</button> })}
      </div>)}</div>}
      <button title="Change the model and how hard it thinks" disabled={disabled} aria-expanded={open === 'model'} onClick={() => setOpen(open === 'model' ? null : 'model')}>{model?.name ?? (now.model ? modelName(now.model) : 'Model')}{now.effort && <span className="effort">{effortOf(now.effort)[0].replace(/ effort$/, '')}</span>}</button>
      {choices.modes.length > 0 && <button title={`Change what ${s.agent === 'codex' ? 'Codex' : 'Claude'} may do without asking`} disabled={disabled} aria-expanded={open === 'mode'} onClick={() => setOpen(open === 'mode' ? null : 'mode')}>{now.mode ? modeOf(s, now.mode)[0] : 'Permissions'}</button>}
    </div>
  )
}
