import { useEffect, useRef, type ReactNode } from 'react'

export function Dialog({ label, onClose, children, className = '' }: { label: string; onClose(): void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current!.showModal()
    // otherwise it is the first button, whatever that does
    ref.current!.querySelector<HTMLElement>('[data-first]')?.focus()
    // go back to where the person was, unless something new has taken the focus
    return () => void setTimeout(() => { if (document.activeElement === document.body && before?.isConnected) before.focus() })
  }, [])
  return (
    <dialog ref={ref} role="dialog" aria-label={label} className={className} onClose={onClose} onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="sheet">{children}</div>
    </dialog>
  )
}
