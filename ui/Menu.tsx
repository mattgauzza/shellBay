import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { over } from './Dialog.tsx'

type Props = { name: string; x: number; y: number; onClose(): void; /** Goes up when what is in it changes size. */ grown?: unknown; children: ReactNode }

/** A menu at the pointer. Each button in it closes it. */
export function Menu({ name, x, y, onClose, grown, children }: Props) {
  const box = useRef<HTMLDivElement>(null)
  // it stays inside the window
  useLayoutEffect(() => {
    const b = box.current!
    b.style.left = `${Math.max(8, Math.min(x, innerWidth - b.offsetWidth - 8))}px`
    b.style.top = `${Math.max(8, Math.min(y, innerHeight - b.offsetHeight - 8))}px`
  }, [x, y, grown])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.querySelector('button')?.focus()
    document.body.dataset.over = String(Number(document.body.dataset.over ?? 0) + 1)
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) onClose() }
    addEventListener('pointerdown', away, true); addEventListener('blur', onClose); addEventListener('resize', onClose)
    return () => {
      removeEventListener('pointerdown', away, true); removeEventListener('blur', onClose); removeEventListener('resize', onClose)
      over()
      // unless what was chosen put the keyboard somewhere
      if (!document.activeElement || document.activeElement === document.body) before?.focus?.()
    }
  }, [])
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose() }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const all = [...box.current!.querySelectorAll('button')], i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(i + step + all.length) % all.length]?.focus()
  }
  return <div className="file-menu" role="menu" aria-label={name} ref={box} onKeyDown={keys} onContextMenu={(e) => e.preventDefault()}>{children}</div>
}
