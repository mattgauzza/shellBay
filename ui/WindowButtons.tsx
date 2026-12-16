import { useEffect, useState } from 'react'

/** The window has no frame of its own, so these are drawn here. */
export function WindowButtons() {
  const [large, setLarge] = useState(false)
  useEffect(() => {
    const look = () => setLarge(window.outerWidth >= screen.availWidth && window.outerHeight >= screen.availHeight)
    look()
    window.addEventListener('resize', look)
    return () => window.removeEventListener('resize', look)
  }, [])
  return (
    <div className="window-buttons">
      <button tabIndex={-1} aria-label="Minimize" onClick={() => bay.window('smallest')}><svg viewBox="0 0 10 10" aria-hidden><path d="M0 5.5h10" /></svg></button>
      <button tabIndex={-1} aria-label={large ? 'Restore' : 'Maximize'} onClick={() => bay.window('largest')}><svg viewBox="0 0 10 10" aria-hidden><path d={large ? 'M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2' : 'M.5.5h9v9h-9z'} /></svg></button>
      <button tabIndex={-1} className="shut" aria-label="Close window" onClick={() => bay.window('close')}><svg viewBox="0 0 10 10" aria-hidden><path d="m0 0 10 10M10 0 0 10" /></svg></button>
    </div>
  )
}
