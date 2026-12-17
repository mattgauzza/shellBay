import { Fragment, useEffect, useRef, type ReactNode } from 'react'
import type { Kind, Pick } from './useSuggest.tsx'

const pic = (d: ReactNode) => <svg viewBox="0 0 16 16" aria-hidden>{d}</svg>
const PICTURES: Record<Kind, ReactNode> = {
  chat: pic(<path d="M2.500 3h11v8h-6l-3 2.500V11h-2z" />),
  folder: pic(<path d="M1.500 12.500v-9h4.500l1.500 2h7v7z" />),
  file: pic(<path d="M3.500 1.500h6l3 3v10h-9zM9.500 1.500v3h3" />),
  command: pic(<><rect x="2" y="2" width="12" height="12" rx="2.500" /><path d="M9.500 5l-3 6" /></>),
  skill: pic(<path d="M8 1.500l1.700 4.800L14.500 8l-4.800 1.700L8 14.500l-1.700-4.800L1.500 8l4.800-1.700z" />),
  add: pic(<path d="M12.500 7l-5 5a3 3 0 0 1-4.300-4.300l5.500-5.500a2 2 0 0 1 2.900 2.900L6.200 10.500a1 1 0 0 1-1.400-1.400L9.500 4.400" />),
  mode: pic(<path d="M8 1.500l5.500 2v4c0 3.500-2.300 5.800-5.500 7-3.200-1.200-5.500-3.500-5.500-7v-4zM5.800 8l1.600 1.600 3-3.200" />),
  model: pic(<><rect x="4" y="4" width="8" height="8" rx="1.500" /><path d="M6.500 1.500V4M9.500 1.500V4M6.500 12v2.500M9.500 12v2.500M1.500 6.500H4M1.500 9.500H4M12 6.500h2.500M12 9.500h2.500" /></>),
  small: pic(<path d="M9.500 2v4.500H14M6.500 14V9.500H2M9.500 6.500l4-4M6.500 9.500l-4 4" />),
  plug: pic(<path d="M6 1.500V5M10 1.500V5M4 5h8v2.500a4 4 0 0 1-8 0zM8 11.500v3" />)
}

/** The suggestions above the message. The keyboard stays in the message. */
export function Suggestions({ list, mark, wait, onMark, onTake, onAway }: { list: Pick[]; mark: number; wait: boolean; onMark(i: number): void; onTake(p: Pick): void; onAway(): void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { if (mark) box.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); else box.current!.scrollTop = 0 }, [mark])
  useEffect(() => {
    const away = (e: Event) => { if (!(e.target as Element).closest?.('.composer')) onAway() }
    addEventListener('pointerdown', away, true)
    return () => removeEventListener('pointerdown', away, true)
  })
  return (
    <div className="suggest" id="suggest" ref={box} role="listbox" aria-label="Suggestions" onMouseDown={(e) => e.preventDefault()}>
      {list.map((p, i) => (
        <Fragment key={p.key}>
          {p.group && p.group !== list[i - 1]?.group && <h4>{p.group}</h4>}
          {/* a list that moves under a resting pointer does not choose what is there now */}
          <div id={`suggest-${i}`} role="option" aria-selected={i === mark} onMouseMove={(e) => { if (i !== mark && (e.movementX || e.movementY)) onMark(i) }} onClick={() => onTake(p)} title={p.about && p.about.length > 60 ? p.about : undefined}>
            {PICTURES[p.kind]}<b>{p.label}</b><span>{p.about}</span>{p.side && <i>{p.side}</i>}{p.on && <i>Now</i>}
          </div>
        </Fragment>
      ))}
      {wait && <p><i className="spin" />{list.length ? 'Getting the rest' : 'Looking'}</p>}
      {!wait && !list.length && <p>Nothing fits</p>}
    </div>
  )
}
