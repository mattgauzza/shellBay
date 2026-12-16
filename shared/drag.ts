import type { RecentChat } from './bridge.ts'

type Box = { x: number; y: number; width: number; height: number }
const plain = (s: string) => s.toLowerCase().replace(/^[^\p{L}\p{N}]+/u, '').trim()

/** The chat that a terminal window shows, going by the window's title. Null when none or several fit. */
export function chatCalled(title: string, chats: RecentChat[]): RecentChat | null {
  const t = plain(title), fits = chats.filter((c) => [c.title, c.name ?? ''].map(plain).some((n) => n.length > 3 && (t === n || t.startsWith(`${n} - `) || t.startsWith(`${n} | `))))
  const running = fits.filter((c) => c.elsewhere), best = running.length ? running : fits
  return best.length === 1 ? best[0] : null
}

/** The window under the pointer, and how far from its left edge. */
export function windowAt<T>(p: { x: number; y: number }, windows: { id: T; box: Box }[]): { id: T; x: number } | null {
  const w = windows.find(({ box: b }) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height)
  return w ? { id: w.id, x: p.x - w.box.x } : null
}

export type Grabbed = { id: number; title: string; /** Where the window's title bar begins. */ top: number }
const BAR = 64, SLIP = 30 // in real pixels: a title bar with tabs on a sharp screen, and how far counts as dragging

/** Follows the mouse from a press on a terminal's title bar or tab. Windows Terminal does not move its window when a tab is dragged, so the mouse is what counts. */
export class Gesture {
  #held = false
  #from: { x: number; y: number; id: number; title: string; moved: boolean } | null = null
  next(p: { down: boolean; x: number; y: number }, grab: () => Grabbed | null): { t: 'move' | 'drop'; id: number; title: string } | null {
    if (p.down && !this.#held) {
      const g = grab()
      this.#from = g && p.y >= g.top - 8 && p.y < g.top + BAR ? { x: p.x, y: p.y, id: g.id, title: g.title, moved: false } : null
    }
    this.#held = p.down
    const f = this.#from
    if (!f) return null
    if (!p.down) this.#from = null
    else if (Math.hypot(p.x - f.x, p.y - f.y) > SLIP) f.moved = true
    return f.moved ? { t: p.down ? 'move' : 'drop', id: f.id, title: f.title } : null
  }
  /** A press on another tab changes the window's title a moment later. */
  retitle(title: string) { if (this.#from && title) this.#from.title = title }
}
