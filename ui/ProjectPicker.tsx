import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Dialog } from './Dialog.tsx'
import type { Project } from '../shared/bridge.ts'

const last = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder
const same = (a: string, b: string) => a.toLowerCase().replace(/[\\/]+$/, '') === b.toLowerCase().replace(/[\\/]+$/, '')
/** Typed or pasted as a whole path, such as C:\work or \\server\work. */
const whole = (s: string) => /^([a-z]:[\\/]|\\\\\S)/i.test(s)
const ROOM = 300

/** A project's folder, found by typing a part of its name. The last choice picks a folder that is not listed. */
export function ProjectPicker({ folder, known, onChange, inline = false }: { inline?: boolean; folder: string; /** Projects that are open now. */ known: Project[]; onChange(folder: string): void }) {
  const [all, setAll] = useState<Project[]>([]), [typed, setTyped] = useState<string | null>(inline ? '' : null), [at, setAt] = useState(0), [box, setBox] = useState<DOMRect | null>(null)
  const input = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null), open = typed !== null
  useEffect(() => { void bay.projects().then(setAll, () => {}) }, [])
  const projects = useMemo(() => { const seen = new Set<string>(); return [...known, ...all].filter((p) => { const k = p.root.toLowerCase(); return !seen.has(k) && seen.add(k) }) }, [known, all])
  const found = useMemo(() => {
    const t = (typed ?? '').trim().replace(/^"(.*)"$/, '$1'), words = t.toLowerCase().split(/\s+/).filter(Boolean)
    if (whole(t)) { const l = projects.filter((p) => p.root.toLowerCase().startsWith(t.toLowerCase())); return l.some((p) => same(p.root, t)) ? l : [{ name: last(t), root: t }, ...l] }
    const fits = projects.filter((p) => words.every((w) => p.root.toLowerCase().includes(w) || p.name.toLowerCase().includes(w)))
    // a name that begins with it comes before a folder that only has it somewhere in its path
    const rank = (p: Project) => (p.name.toLowerCase().startsWith(t.toLowerCase()) ? 0 : p.name.toLowerCase().includes(t.toLowerCase()) ? 1 : 2)
    return t ? fits.sort((a, b) => rank(a) - rank(b)) : fits
  }, [typed, projects])
  const shut = () => { if (!inline) setTyped(null) }
  const show = () => { setTyped(''); setAt(0) }
  const choose = (f: string) => { onChange(f); shut() }
  const browse = async () => { shut(); const f = await bay.pickFolder(folder).catch(() => null); if (f) onChange(f); input.current?.focus() }
  const take = (i: number) => (i < found.length ? choose(found[i].root) : void browse())
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [at, open, typed])
  // what is around it can still change, such as when the servers are known
  useLayoutEffect(() => {
    if (!open || inline) return
    const place = () => setBox(input.current!.getBoundingClientRect()), o = new ResizeObserver(place), around = input.current!.closest('dialog')!
    place()
    o.observe(around)
    addEventListener('resize', place); around.addEventListener('scroll', place)
    return () => { o.disconnect(); removeEventListener('resize', place); around.removeEventListener('scroll', place) }
  }, [open, inline])
  const key = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (step) { e.preventDefault(); if (open) setAt((at + step + found.length + 1) % (found.length + 1)); else show() }
    else if (open && e.key === 'Enter') { e.preventDefault(); take(at) }
    // the box stays open, only the list goes
    else if (!inline && open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); shut() }
  }
  const up = !!box && innerHeight - box.bottom < ROOM && box.top > innerHeight - box.bottom
  return (
    <div className="field picker">
      <label htmlFor="folder">{inline ? 'Search projects' : 'Project'}</label>
      <input id="folder" data-first={inline || undefined} ref={input} role="combobox" aria-expanded={open} aria-controls="projects" aria-autocomplete="list" aria-activedescendant={open ? `project-${at}` : undefined} autoComplete="off" spellCheck={false}
        value={typed ?? last(folder)} placeholder={inline ? 'Filter by name or path' : open ? `${last(folder)}, or type to search` : 'Choose a project'} onMouseDown={() => { if (!open) show() }} onKeyDown={key} onBlur={inline ? undefined : shut}
        onChange={(e) => { setTyped(open ? e.target.value : (e.nativeEvent as InputEvent).data ?? e.target.value); setAt(0) }} />
      <svg className="down" viewBox="0 0 16 16" aria-hidden><path d="m4 6.5 4 4 4-4" /></svg>
      {folder && <p className="note path" title={folder}>{folder}</p>}
      {open && (inline || box) && (
        <ul id="projects" ref={list} role="listbox" aria-label="Projects" style={!box ? { position: 'static', maxHeight: 'min(340px, 40vh)' } : { left: box.left, width: box.width, maxHeight: Math.min(ROOM, (up ? box.top : innerHeight - box.bottom) - 12), ...(up ? { bottom: innerHeight - box.top + 4 } : { top: box.bottom + 4 }) }} onMouseDown={(e) => e.preventDefault()}>
          {inline && !found.length && <li role="presentation">No matching projects</li>}
          {found.map((p, i) => <li key={p.root} id={`project-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => take(i)}><b>{p.name}</b><span>{p.root}</span></li>)}
          <li id={`project-${found.length}`} className="new" role="option" aria-selected={at === found.length} onMouseMove={() => setAt(found.length)} onClick={() => take(found.length)}><b>New project</b><span>Choose a folder</span></li>
        </ul>
      )}
    </div>
  )
}

export function SwitchProject({ id, folder, known, onClose }: { id: string; folder: string; known: Project[]; onClose(): void }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const change = async (cwd: string) => {
    if (busy) return
    if (same(cwd, folder)) return onClose()
    setBusy(true)
    try { await bay.ask('switch-project', { id, cwd }); onClose() }
    catch (e) { setError((e as Error).message); setBusy(false) }
  }
  return (
    <Dialog label="Switch project" onClose={onClose}>
      <h2>Switch project</h2>
      <p className="note">The chat will restart in the selected folder. Your files stay where they are.</p>
      {busy ? <p>Switching project...</p> : <ProjectPicker inline folder={folder} known={known} onChange={change} />}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button onClick={() => bay.openFolder(folder)}>Open current folder in Explorer</button>
        <button onClick={onClose}>{busy ? 'Dismiss' : 'Cancel'}</button>
      </div>
    </Dialog>
  )
}
