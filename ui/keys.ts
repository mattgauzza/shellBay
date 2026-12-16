export type KeyInput = { key: string; ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }
export type Bindings = Record<string, string>

/** Every shortcut the app takes from the terminal. Several keys for one action are separated by a space. */
export const DEFAULTS: Bindings = {
  search: 'Ctrl+K', history: 'Ctrl+Shift+H', next: 'Ctrl+Tab Alt+ArrowDown', previous: 'Ctrl+Shift+Tab Alt+ArrowUp',
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`jump-${i + 1}`, `Ctrl+${i + 1}`])),
  'next-needy': 'Ctrl+Shift+A', 'reopen-last': 'Ctrl+Shift+T', new: 'Ctrl+Shift+N', close: 'Ctrl+Shift+W', 'toggle-sidebar': 'Ctrl+B',
  copy: 'Ctrl+C Ctrl+Shift+C', paste: 'Ctrl+V Ctrl+Shift+V', 'new-line': 'Shift+Enter', top: 'Ctrl+Shift+Home', bottom: 'Ctrl+Shift+End', bigger: 'Ctrl+= Ctrl+Shift++', smaller: 'Ctrl+-'
}
const IN_LIST: Bindings = { previous: 'ArrowUp', next: 'ArrowDown', 'to-terminal': 'Enter', close: 'Delete', rename: 'F2' }

const named = (e: KeyInput) => `${e.ctrl ? 'ctrl+' : ''}${e.alt ? 'alt+' : ''}${e.shift ? 'shift+' : ''}${e.key.toLowerCase()}`
const normal = (combo: string) => {
  const parts = combo.toLowerCase().replace(/\+\+$/, '+plus').split('+').map((p) => (p === 'plus' ? '+' : p)), key = parts.pop()!
  return ['ctrl', 'alt', 'shift'].filter((m) => parts.includes(m)).map((m) => `${m}+`).join('') + key
}
const find = (b: Bindings, pressed: string) => Object.keys(b).find((a) => b[a].split(/\s+/).some((c) => c && normal(c) === pressed)) ?? null

/** What a key press means to the app, or null when it belongs to the program in the terminal. */
export function action(e: KeyInput, where: 'terminal' | 'list', hasSelection: boolean, changed: Bindings = {}): string | null {
  if (e.meta) return null
  const pressed = named(e), mine: Bindings = { ...DEFAULTS }
  for (const [a, c] of Object.entries(changed)) if (a in DEFAULTS && typeof c === 'string') mine[a] = c
  const found = find(mine, pressed)
  if (found === 'copy' && !hasSelection) return null // Ctrl+C still interrupts
  if (where === 'terminal') return found
  if (found && !['copy', 'paste', 'new-line'].includes(found)) return found
  return find(IN_LIST, pressed) ?? (e.key.length === 1 && e.key !== ' ' && !e.ctrl && !e.alt ? 'type' : null)
}
