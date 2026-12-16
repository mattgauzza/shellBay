import type { ReactNode } from 'react'

/** Places that are not a session. Each opens as a tab. */
export type Page = 'history' | 'storage'
const icon = (d: ReactNode) => <svg viewBox="0 0 16 16" aria-hidden>{d}</svg>
export const PAGES: Record<Page, { name: string; keys?: string; icon: ReactNode }> = {
  history: { name: 'History', keys: 'Ctrl+Shift+H', icon: icon(<><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></>) },
  storage: { name: 'Storage', icon: icon(<><ellipse cx="8" cy="4" rx="5.5" ry="2" /><path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" /></>) }
}
export const ALL = Object.keys(PAGES) as Page[]
