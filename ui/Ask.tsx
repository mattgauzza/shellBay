import { useEffect, useRef, useState } from 'react'

export const SITES = [['chatgpt', 'ChatGPT'], ['gemini', 'Gemini']] as const
export type Site = (typeof SITES)[number][0]
const SITE = 'ask site'
export const lastSite = (): Site => (localStorage.getItem(SITE) === 'gemini' ? 'gemini' : 'chatgpt')
/** Where something of shellBay can be over the page: a menu, a question or the list of news. The page gets shorter for a short note at the bottom. */
const SPOTS = [[.1, .04], [.5, .04], [.96, .04], [.5, .3], [.04, .5], [.96, .5]]

/** ChatGPT or Gemini as a tab. The site is a window of its own that lies over the empty part here, so it has to make room for anything that is shown there. */
export function Ask({ hidden, asked, onError }: { hidden: boolean; /** Something new to ask. "n" tells two that are the same apart. */ asked: { site: Site; text: string; n: number } | null; onError(text: string): void }) {
  const [site, setSite] = useState<Site>(() => asked?.site ?? lastSite()), hole = useRef<HTMLDivElement>(null), done = useRef(0)
  useEffect(() => { if (asked) setSite(asked.site) }, [asked])
  useEffect(() => () => { for (const [s] of SITES) void bay.site('close', s) }, [])
  useEffect(() => {
    if (hidden) return
    localStorage.setItem(SITE, site)
    const el = hole.current!
    let was = '', frame = 0, over = false
    const put = () => {
      const b = el.getBoundingClientRect(), free = b.width > 0 && SPOTS.every(([x, y]) => document.elementFromPoint(b.left + b.width * x, b.top + b.height * y) === el)
      const k = devicePixelRatio, at = free ? { x: Math.round(b.left * k), y: Math.round(b.top * k), width: Math.round(b.width * k), height: Math.round(b.height * k) } : null, now = JSON.stringify(at)
      if (now !== was) { was = now; void bay.site('place', site, at) }
    }
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(put) }
    const size = new ResizeObserver(soon), change = new MutationObserver(soon)
    const text = asked && asked.site === site && asked.n !== done.current ? asked.text : ''
    if (asked && asked.site === site) done.current = asked.n
    void bay.site('show', site, text).then(() => { if (over) return; size.observe(el); change.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open', 'class'] }); put() }, (e: Error) => onError(`The page could not be opened. ${e.message}`))
    return () => { over = true; size.disconnect(); change.disconnect(); cancelAnimationFrame(frame); void bay.site('place', site, null) }
  }, [hidden, site, asked])
  return (
    <div className="ask-page" hidden={hidden}>
      <header>
        <div className="kinds" role="radiogroup" aria-label="Where to ask">
          {SITES.map(([s, name]) => <label key={s}><input type="radio" name="site" checked={site === s} onChange={() => setSite(s)} /><span>{name}</span></label>)}
        </div>
        <button onClick={() => void bay.site('go', site, 'new')}>New chat</button>
        <button onClick={() => void bay.site('go', site, 'back')}>Back</button>
        <button onClick={() => void bay.site('go', site, 'again')}>Reload</button>
        <button onClick={() => void bay.site('go', site, 'browser')}>Open in browser</button>
      </header>
      <div className="hole" ref={hole} />
    </div>
  )
}
