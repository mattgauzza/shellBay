import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FileRow } from '../shared/bridge.ts'

export type MenuAt = { f: FileRow; x: number; y: number }
type Props = { of: string; at: MenuAt; onOpen(f: FileRow): void; onUsed(f: FileRow): void; onClose(): void; onError(text: string): void }

/** What can be done with a file: open it, choose with what, open its folder. */
export function FileMenu({ of, at: { f, x, y }, onOpen, onUsed, onClose, onError }: Props) {
  const box = useRef<HTMLDivElement>(null), [programs, setPrograms] = useState<{ id: string; name: string }[] | null>(null)
  useEffect(() => { let off = false; bay.programs(of, f.file).then((p) => { if (!off) setPrograms(p) }, () => { if (!off) setPrograms([]) }); return () => { off = true } }, [of, f.file])
  // it stays inside the window, also once the programs are known
  useLayoutEffect(() => {
    const b = box.current!
    b.style.left = `${Math.max(8, Math.min(x, innerWidth - b.offsetWidth - 8))}px`
    b.style.top = `${Math.max(8, Math.min(y, innerHeight - b.offsetHeight - 8))}px`
  }, [x, y, programs])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.querySelector('button')?.focus()
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) onClose() }
    addEventListener('pointerdown', away, true); addEventListener('blur', onClose); addEventListener('resize', onClose)
    return () => { removeEventListener('pointerdown', away, true); removeEventListener('blur', onClose); removeEventListener('resize', onClose); before?.focus?.() }
  }, [])
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); onClose() }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const all = [...box.current!.querySelectorAll('button')], i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(i + step + all.length) % all.length]?.focus()
  }
  const go = (run: () => void) => () => { onClose(); run() }
  const opened = (p: Promise<string | null>) => void p.then((wrong) => { if (wrong) onError(wrong); else onUsed(f) }, (e) => onError(e.message))
  const item = (name: string, run: () => void, key = name) => <button key={key} role="menuitem" onClick={go(run)}>{name}</button>
  return (
    <div className="file-menu" role="menu" aria-label={f.name} ref={box} onKeyDown={keys} onContextMenu={(e) => e.preventDefault()}>
      {!f.place && item('Open', () => onOpen(f))}
      {item('Open in Explorer', () => opened(bay.reveal(of, f.file)))}
      {item('Copy path', () => bay.copy(f.file))}
      {!f.place && <>
        <h4>Open with</h4>
        {programs?.map((p) => item(p.name, () => opened(bay.openWith(of, f.file, p.id)), p.id))}
        {item('Another program', () => opened(bay.openWith(of, f.file)))}
      </>}
    </div>
  )
}
