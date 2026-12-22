import { useEffect, useMemo, useRef, useState } from 'react'
import type { Port, Program } from '../shared/bridge.ts'
import { ago } from './Sidebar.tsx'
import { size } from './Usage.tsx'

const EVERY_MS = 5000
const portsOf = (p: Program) => [...new Set(p.ports.map((x) => x.port))]
/** Where it can be reached, in a few words. */
export const portText = (p: Program) => { const n = portsOf(p); return n.length ? `${n.length === 1 ? 'Port' : 'Ports'} ${n.slice(0, 3).join(', ')}${n.length > 3 ? ' and more' : ''}` : '' }

/** What agents run or left running in these projects, by the project's key. Looked at again every few seconds while the window is in view. */
export function usePrograms(roots: string[]) {
  const [all, setAll] = useState<Program[]>([]), key = [...roots].sort().join('\n'), again = useRef(() => {})
  useEffect(() => {
    let off = false, timer: ReturnType<typeof setTimeout>, turn = 0
    const look = async () => {
      clearTimeout(timer)
      const mine = ++turn
      if (document.visibilityState === 'visible') {
        const now = await bay.background(key ? key.split('\n') : []).catch(() => null)
        if (off || mine !== turn) return
        if (now) setAll((was) => (JSON.stringify(was) === JSON.stringify(now) ? was : now))
      }
      timer = setTimeout(look, EVERY_MS)
    }
    again.current = () => void look()
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [key])
  const by = useMemo(() => {
    const m = new Map<string, Program[]>()
    for (const p of all) m.set(p.root.toLowerCase(), [...(m.get(p.root.toLowerCase()) ?? []), p])
    return m
  }, [all])
  return { programs: by, lookAgain: () => again.current() }
}

/** Programs that keep running by themselves, with a way to open and to stop each. */
export function Programs({ all, onOpen, onChange, onError }: { all: Program[]; /** Shows what it prints. */ onOpen?(p: Program): void; onChange(): void; onError(text: string): void }) {
  const [sure, setSure] = useState<string | null>(null), [busy, setBusy] = useState<string | null>(null)
  const stop = async (p: Program) => {
    setBusy(p.began); setSure(null)
    try { if (!(await bay.stopProgram(p))) onError(`${p.runs.slice(0, 60)} could not be stopped`) } catch (e: any) { onError(e.message) }
    setBusy(null); onChange()
  }
  const open = async (x: Port) => {
    const url = await bay.portAddress(x.host, x.port).catch(() => null)
    if (url) bay.openLink(url); else onError(`Nothing answers on port ${x.port}`)
  }
  return all.map((p) => (
    <div key={p.began + p.pid} className="program">
      <i className="dot running" />{onOpen ? <button className="name" title={`See what it prints\n${p.runs}\nin ${p.folder}`} onClick={() => onOpen(p)}>{p.runs}</button> : <b title={`${p.runs}\nin ${p.folder}`}>{p.runs}</b>}
      <span>{[portText(p), p.quiet === null ? '' : Date.now() - p.quiet < 2 * EVERY_MS + 2000 ? 'active' : ago(p.quiet) === 'now' ? 'idle' : `idle for ${ago(p.quiet)}`, `${size(p.memory)}`, `started ${ago(p.at) === 'now' ? 'just now' : `${ago(p.at)} ago`}`].filter(Boolean).join(', ')}</span>
      {p.ports.some((x) => x.open) && <span>Other devices on your network can reach it</span>}
      <div>
        {sure === p.began ? <><button className="stop" onClick={() => void stop(p)}>Stop it now</button><button onClick={() => setSure(null)}>Keep it</button></> : <>
          {p.ports.length > 0 && <button onClick={() => void open(p.ports[0])}>Open in the browser</button>}
          <button disabled={busy === p.began} onClick={() => setSure(p.began)}>{busy === p.began ? 'Stopping' : 'Stop'}</button>
        </>}
      </div>
    </div>
  ))
}
