import { useEffect, useRef, useState } from 'react'
import type { OutsideTerminal } from '../shared/bridge.ts'
import { percentOf } from './Usage.tsx'

const EVERY_MS = 3000
export type Seen = OutsideTerminal & { percent: number | null }
/** The title of its window. Terminals put a moving sign in front. */
export const titleOf = (t: OutsideTerminal) => t.title.replace(/^[^\p{L}\p{N}"'([/~.]+/u, '') || t.name

/** The terminals outside shellBay, looked at every few seconds while they are on screen. */
export function useOutside(hidden: boolean) {
  const [outside, setOutside] = useState<Seen[] | null>(null), before = useRef({ at: 0, cpu: new Map<number, number>() })
  useEffect(() => {
    if (hidden) return
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const at = performance.now(), all = await bay.outside().catch(() => null)
        if (off) return
        if (all) {
          const was = before.current
          setOutside(all.map((t) => ({ ...t, percent: t.load && was.cpu.has(t.pid) ? percentOf(t.load.cpu - was.cpu.get(t.pid)!, at - was.at, t.load.cores) : null })))
          before.current = { at, cpu: new Map(all.flatMap((t) => (t.load ? [[t.pid, t.load.cpu]] : []))) }
        }
      }
      timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [hidden])
  return outside
}
