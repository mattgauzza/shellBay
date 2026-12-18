import type { ReactNode } from 'react'

/** Places that are not a session. Each opens as a tab. */
export type Page = 'home' | 'search' | 'ask' | 'history' | 'live' | 'schedule' | 'servers' | 'storage' | 'settings' | 'watch' | 'project' | 'program' | 'changes'
export const icon = (d: ReactNode) => <svg viewBox="0 0 16 16" aria-hidden>{d}</svg>
export const PAGES: Record<Page, { name: string; keys?: string; icon: ReactNode }> = {
  home: { name: 'Home', icon: icon(<path d="M2.5 7.5 8 2.8l5.5 4.7v6h-4v-4h-3v4h-4z" />) },
  search: { name: 'Search', keys: 'Ctrl+K', icon: icon(<><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3.5 3.5" /></>) },
  ask: { name: 'Quick ask', icon: icon(<path d="M3.5 2.500h9a1.500 1.500 0 0 1 1.500 1.500v6a1.500 1.500 0 0 1-1.500 1.500H8L4.500 14v-2.500h-1A1.500 1.500 0 0 1 2 10V4a1.500 1.500 0 0 1 1.500-1.500ZM5 6h6M5 8.500h3.500" />) },
  history: { name: 'History', keys: 'Ctrl+Shift+H', icon: icon(<><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></>) },
  live: { name: 'Live terminals', icon: icon(<><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="m4.5 6 2 2-2 2M8.5 10.5h3" /></>) },
  schedule: { name: 'Schedule', icon: icon(<><rect x="2" y="3" width="12" height="11" rx="1.5" /><path d="M2 6.5h12M5 1.5v3M11 1.5v3M8 8.5v2l1.5 1" /></>) },
  servers: { name: 'Servers', icon: icon(<><rect x="2" y="2.5" width="12" height="4.5" rx="1.2" /><rect x="2" y="9" width="12" height="4.5" rx="1.2" /><path d="M4.5 4.75h.01M4.5 11.25h.01" /></>) },
  storage: { name: 'Storage', icon: icon(<><ellipse cx="8" cy="4" rx="5.5" ry="2" /><path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" /></>) },
  settings: { name: 'Settings', icon: <svg viewBox="0 0 24 24" className="filled" aria-hidden><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z" /></svg> },
  project: { name: 'Project', icon: icon(<path d="M2 4.5h4l1.500 1.500H14v7H2z" />) },
  program: { name: 'Program', icon: icon(<><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M1.5 5.500h13M5 8.500h6M5 11h3.500" /></>) },
  changes: { name: 'Changes', icon: icon(<path d="M5 2.500v6M2 5.500h6M9 12.500h5M11.500 2.500 4.500 13.500" />) },
  watch: { name: 'Open elsewhere', icon: icon(<><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" /><circle cx="8" cy="8" r="2" /></>) }
}
/** Quick ask is hidden until it can do more than open a website. Its test turns it on. */
export const QUICK_ASK = localStorage.getItem('quick ask') === '1'
/** Those in the menu. Settings have a button at the top, and a project and a chat that is open elsewhere are opened from their own rows. */
export const ALL = (Object.keys(PAGES) as Page[]).filter((p) => p !== 'watch' && p !== 'project' && p !== 'program' && p !== 'changes' && p !== 'settings' && (p !== 'ask' || QUICK_ASK))
