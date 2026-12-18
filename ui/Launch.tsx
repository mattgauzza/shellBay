// What a session can start with, as tiles: the agents first, then a terminal and any other command.
import type { ReactNode } from 'react'

export type Tile = {
  key: string; name: string
  /** What it runs, in small letters under its name. */
  sub: string
  /** Its color, when it is an agent shellBay knows. */
  agent?: string
  /** A terminal or another command, which comes after the agents. */
  plain?: boolean
  /** What its square shows, when not the first letter of its name. */
  mark?: string
}

/** The letter of what it is, on its color. */
const Mark = ({ t }: { t: Tile }) => <i className={`mark ${t.plain ? 'plain' : ''}`} aria-hidden>{t.mark ?? (t.plain ? '…' : t.name[0])}</i>
const inside = (t: Tile) => <><Mark t={t} /><span><b>{t.name}</b><small>{t.sub}</small></span></>

/** Buttons that start one each. */
export function Launchers({ tiles, busy, onStart, children }: { tiles: Tile[]; busy?: boolean; onStart(t: Tile): void; children?: ReactNode }) {
  return (
    <div className="launchers">
      {tiles.map((t, i) => <button key={t.key} type="button" className={`launch ${t.agent ? `by-${t.agent}` : ''} ${t.plain ? 'plain' : ''} ${t.plain && !tiles[i - 1]?.plain ? 'first-plain' : ''}`} disabled={busy} onClick={() => onStart(t)}>{inside(t)}</button>)}
      {children}
    </div>
  )
}

/** The same, as a choice of one. */
export function LaunchChoice({ tiles, chosen, label, name = 'kind', onChoose }: { tiles: Tile[]; chosen: string; label: string; name?: string; onChoose(t: Tile): void }) {
  return (
    <div className="launchers choice" role="radiogroup" aria-label={label}>
      {tiles.map((t, i) => (
        <label key={t.key} className={`launch ${t.agent ? `by-${t.agent}` : ''} ${t.plain ? 'plain' : ''} ${t.plain && !tiles[i - 1]?.plain ? 'first-plain' : ''}`}>
          <input type="radio" name={name} checked={chosen === t.key} autoFocus={chosen === t.key} onChange={() => onChoose(t)} />
          {inside(t)}
        </label>
      ))}
    </div>
  )
}
