// Finding words in a chat page with Ctrl+F. What is found is marked in place, and nothing on the page changes.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { MOST, spots } from './spots.ts'

type Props = {
  within: RefObject<HTMLElement | null>
  /** Changes when the page does, so it looks again. */
  again: string
  /** Changes each time Ctrl+F is pressed, so the words are chosen again. */
  asked: number
  /** Earlier parts of the chat are not on the page yet. */
  more: boolean
  onClose(): void
}
export function Find({ within, again, asked, more, onClose }: Props) {
  const [words, setWords] = useState(''), [at, setAt] = useState(0), [found, setFound] = useState<Range[]>([]), field = useRef<HTMLInputElement>(null)
  useEffect(() => { field.current?.focus(); field.current?.select() }, [asked])
  useEffect(() => {
    const root = within.current, out: Range[] = []
    if (root && words) {
      // the buttons under each message are not part of what was said
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (x) => (x.parentElement?.closest('article > footer, .sent-pictures') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
      for (let x = walk.nextNode(); x && out.length < MOST; x = walk.nextNode()) {
        for (const [a, b] of spots(x.nodeValue ?? '', words)) { const r = new Range(); r.setStart(x, a); r.setEnd(x, b); out.push(r) }
      }
    }
    setFound(out)
    setAt((n) => Math.min(n, Math.max(0, out.length - 1)))
  }, [words, again])
  useLayoutEffect(() => {
    const marks = CSS.highlights, r = found[at]
    marks.set('find', new Highlight(...found))
    if (!r) { marks.delete('find-now'); return }
    marks.set('find-now', new Highlight(r))
    // a match in a folded part opens it
    for (let d = r.startContainer.parentElement?.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) (d as HTMLDetailsElement).open = true
    const box = within.current?.closest('.scroll'), place = r.getBoundingClientRect()
    if (box && place.height) { const b = box.getBoundingClientRect(); if (place.top < b.top + 40 || place.bottom > b.bottom - 40) box.scrollTop += place.top - b.top - box.clientHeight / 2 }
  }, [found, at])
  useEffect(() => () => { CSS.highlights.delete('find'); CSS.highlights.delete('find-now') }, [])
  // every match has a mark beside the scroll bar, where it is in the whole chat
  const [rail, setRail] = useState<{ box: DOMRect; ticks: { y: number; i: number }[] } | null>(null)
  useLayoutEffect(() => {
    const box = within.current?.closest<HTMLElement>('.scroll')
    if (!box || !found.length) { setRail(null); return }
    const place = () => {
      const b = box.getBoundingClientRect(), seen = new Set<number>(), ticks: { y: number; i: number }[] = []
      found.forEach((r, i) => {
        const at = r.getBoundingClientRect(), on = at.height ? at : r.startContainer.parentElement?.getBoundingClientRect()
        if (!on) return
        const y = Math.round(((on.top - b.top + box.scrollTop) / Math.max(1, box.scrollHeight)) * b.height)
        if (!seen.has(y)) { seen.add(y); ticks.push({ y, i }) }
      })
      setRail({ box: b, ticks })
    }
    place()
    const watch = new ResizeObserver(place); watch.observe(box); if (within.current) watch.observe(within.current)
    return () => watch.disconnect()
  }, [found])
  const nowY = rail && found[at] ? rail.ticks.find((t) => t.i === at)?.y ?? (() => { const b = rail.box, r = found[at].getBoundingClientRect(), box = within.current?.closest<HTMLElement>('.scroll'); return box && r.height ? Math.round(((r.top - b.top + box.scrollTop) / box.scrollHeight) * b.height) : null })() : null
  const step = (by: number) => { if (found.length) setAt((n) => (n + by + found.length) % found.length) }
  const count = !words ? '' : found.length ? `${at + 1} of ${found.length}${found.length >= MOST ? '+' : ''}` : 'Not found'
  return (
    <div className="find" role="search">
      {rail && <div className="find-rail" aria-hidden style={{ top: rail.box.top, left: rail.box.right - 12, height: rail.box.height }}>
        {rail.ticks.map((t) => <i key={t.i} style={{ top: t.y }} onClick={() => setAt(t.i)} />)}
        {nowY !== null && <b style={{ top: nowY }} />}
      </div>}
      <input ref={field} value={words} placeholder="Find in this chat" aria-label="Find in this chat" spellCheck={false}
        onChange={(e) => { setWords(e.target.value); setAt(0) }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() } }} />
      {count && <span className="found" title={more ? 'Only the part of the chat that is shown. Show earlier to look further back.' : undefined}>{count}{more && !found.length ? ' in what is shown' : ''}</span>}
      <button className="icon" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!found.length} onClick={() => step(-1)}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 13V3.500M4 7.500l4-4 4 4" /></svg></button>
      <button className="icon" aria-label="Next match" title="Next match (Enter)" disabled={!found.length} onClick={() => step(1)}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 3v9.500M4 8.500l4 4 4-4" /></svg></button>
      <button className="icon" aria-label="Close find" title="Close (Esc)" onClick={onClose}><svg viewBox="0 0 16 16" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
    </div>
  )
}
