import { useEffect, useRef, type ReactNode } from 'react'

/** One thing less is open over the page. */
export function over() { const n = Number(document.body.dataset.over ?? 0) - 1; if (n > 0) document.body.dataset.over = String(n); else delete document.body.dataset.over }

export function Dialog({ label, onClose, children, className = '' }: { label: string; onClose(): void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current!.showModal()
    // Chrome in the side panel sits above the page, so it steps aside while this is open
    document.body.dataset.over = String(Number(document.body.dataset.over ?? 0) + 1)
    // otherwise it is the first button, whatever that does
    ref.current!.querySelector<HTMLElement>('[data-first]')?.focus()
    // go back to where the person was, unless something new has taken the focus
    return () => { over(); void setTimeout(() => { if (document.activeElement === document.body && before?.isConnected) before.focus() }) }
  }, [])
  return (
    <dialog ref={ref} role="dialog" aria-label={label} className={className} onClose={onClose} onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="sheet">{children}</div>
    </dialog>
  )
}
