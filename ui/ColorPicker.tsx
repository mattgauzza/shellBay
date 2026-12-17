import { useEffect, useRef, useState } from 'react'
import { PALETTE, inkOn } from './colors.ts'

/** Colors to choose from, any other one, and the way back to the one it had by itself. */
export function ColorPicker({ name, color, onPick }: { name: string; color: string; onPick(color: string | null): void }) {
  const own = !PALETTE.some(([c]) => c === color.toLowerCase()), [now, setNow] = useState(color), timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => setNow(color), [color])
  // the picker of Windows says every color the pointer goes over
  const later = (c: string) => { setNow(c); clearTimeout(timer.current); timer.current = setTimeout(() => onPick(c), 120) }
  return (
    <div className="colors" role="group" aria-label={`Color of ${name}`}>
      {PALETTE.map(([c, called]) => <button key={c} aria-label={called} title={called} aria-pressed={c === color.toLowerCase()} style={{ background: c, color: inkOn(c) }} onClick={() => onPick(c)}>{c === color.toLowerCase() && '✓'}</button>)}
      <label className={own ? 'on' : ''} title="Any other color"><input type="color" aria-label="Any other color" value={now} onChange={(e) => later(e.target.value)} />Other</label>
      <button className="link" onClick={() => onPick(null)}>Reset</button>
    </div>
  )
}
