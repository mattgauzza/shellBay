import { useEffect, useRef } from 'react'
import type { Info } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { action } from './keys.ts'
import { opening, shown } from './Terminal.tsx'

type Props = { run(name: string, on: Session | null): boolean; list: Session[]; now: Session | null; info: Info }

/** Listens for shortcuts before the terminal sees them. */
export function useKeys({ run, list, now, info }: Props) {
  const keys = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement, inTerminal = !!el.closest('.term'), row = el.closest<HTMLElement>('[data-session]'), typing = !inTerminal && el.matches('input, textarea')
    if (e.isComposing || document.querySelector('dialog[open]') || (typing && !e.ctrlKey)) return
    const inList = !!row || el === document.body
    const name = action({ key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey }, inList ? 'list' : 'terminal', !!shown?.term.hasSelection(), info.keys)
    if (!name || (['copy', 'paste', 'new-line'].includes(name) && !inTerminal)) return
    const on = row ? list.find((s) => s.id === row.dataset.session) ?? null : now
    if (name === 'type') {
      if (!shown || on?.id !== now?.id) return
      const message = document.querySelector<HTMLElement>('.composer textarea')
      if (message) return message.focus() // the key itself lands there
      shown.term.focus()
      bay.write(shown.session.id, e.key)
    } else {
      const arrow = inList && !e.altKey && !e.ctrlKey && (name === 'next' || name === 'previous')
      if (arrow) opening.focus = false
      if (!run(name, on)) return
      // arrow keys stay in the list, so Delete and F2 work on what they reach
      if (arrow) requestAnimationFrame(() => { opening.focus = true; document.querySelector<HTMLElement>('[data-session][aria-current=true]')?.focus() })
    }
    e.preventDefault()
    e.stopPropagation()
  }
  const latest = useRef(keys)
  latest.current = keys
  useEffect(() => {
    const f = (e: KeyboardEvent) => latest.current(e)
    window.addEventListener('keydown', f, true) // before the terminal sees it
    return () => window.removeEventListener('keydown', f, true)
  }, [])
}
