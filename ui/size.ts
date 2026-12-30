import { useSyncExternalStore } from 'react'

/** How large everything in shellBay is, in percent of its usual size. The terminal's own text size comes on top. */
const KEY = 'size', LEAST = 90, MOST = 150, STEP = 10
const heard = new Set<() => void>()
export const size = () => { const n = Number(localStorage.getItem(KEY)) || 100; return Math.min(MOST, Math.max(LEAST, n)) }
const show = () => { bay.zoom(size() / 100); heard.forEach((f) => f()) }
export const sizeBy = (steps: number) => { localStorage.setItem(KEY, String(Math.min(MOST, Math.max(LEAST, size() + steps * STEP)))); show() }
export const useSize = () => useSyncExternalStore((f) => { heard.add(f); return () => { heard.delete(f) } }, size)
/** Each window starts at the size that was chosen, and follows when another one changes it. */
export function startSize() {
  if (size() !== 100) show()
  addEventListener('storage', (e) => { if (e.key === KEY) show() })
}
