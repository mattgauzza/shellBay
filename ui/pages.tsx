import type { ReactNode } from 'react'

/** Places that are not a session. Each opens as a tab. */
export type Page = 'home' | 'search' | 'history' | 'live' | 'servers' | 'storage' | 'watch'
export const icon = (d: ReactNode) => <svg viewBox="0 0 16 16" aria-hidden>{d}</svg>
export const PAGES: Record<Page, { name: string; keys?: string; icon: ReactNode }> = {
  home: { name: 'Home', icon: icon(<path d="M2.5 7.5 8 2.8l5.5 4.7v6h-4v-4h-3v4h-4z" />) },
  search: { name: 'Search', keys: 'Ctrl+K', icon: icon(<><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3.5 3.5" /></>) },
  history: { name: 'History', keys: 'Ctrl+Shift+H', icon: icon(<><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></>) },
  live: { name: 'Live terminals', icon: icon(<><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="m4.5 6 2 2-2 2M8.5 10.5h3" /></>) },
  servers: { name: 'Servers', icon: icon(<><rect x="2" y="2.5" width="12" height="4.5" rx="1.2" /><rect x="2" y="9" width="12" height="4.5" rx="1.2" /><path d="M4.5 4.75h.01M4.5 11.25h.01" /></>) },
  storage: { name: 'Storage', icon: icon(<><ellipse cx="8" cy="4" rx="5.5" ry="2" /><path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" /></>) },
  watch: { name: 'Open elsewhere', icon: icon(<><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" /><circle cx="8" cy="8" r="2" /></>) }
}
/** Those in the menu. A chat that is open elsewhere is watched from its own row. */
export const ALL = (Object.keys(PAGES) as Page[]).filter((p) => p !== 'watch')
