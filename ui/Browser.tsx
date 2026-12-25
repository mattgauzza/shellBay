import { useEffect, useRef, useState } from 'react'
import type { Session } from '../shared/types.ts'
import { useStore } from './store.ts'

/** The Browser tab: shellBay's own browser, with its own sign-ins, where agents open pages while the person watches. The showing tab is a window of its own that lies over the empty part here. */
export function Browser({ session }: { session: Session }) {
  const { browser } = useStore(), view = useRef<HTMLDivElement>(null)
  const tabs = browser?.tabs ?? [], showing = browser?.showing ?? null

  // this chat's tab comes forward when its panel shows
  useEffect(() => { bay.browserAct('look', session.id) }, [session.id])
  // the showing tab goes where the empty part is, and steps aside while a menu or dialog lies over it
  useEffect(() => {
    const el = view.current!
    let was = '', frame = 0
    const put = () => {
      const r = el.getBoundingClientRect(), free = r.width > 0 && r.height > 0 && !document.body.dataset.over && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el
      const now = JSON.stringify([r.left, r.top, r.width, r.height, free])
      if (now !== was) { was = now; bay.browserPlace(r.left, r.top, r.width, r.height, free) }
    }
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(put) }
    const sized = new ResizeObserver(soon), marked = new MutationObserver(soon)
    sized.observe(el); marked.observe(document.body, { attributes: true, subtree: true, childList: true })
    addEventListener('resize', soon)
    put()
    return () => { cancelAnimationFrame(frame); sized.disconnect(); marked.disconnect(); removeEventListener('resize', soon); bay.browserPlace(0, 0, 0, 0, false) }
  }, [])

  return (
    <div className="browser">
      <div className="browser-tabs" role="tablist" aria-label="Browser tabs">
        {tabs.map((t) => <span key={t.id} className="browser-tab" role="tab" aria-selected={t.id === showing}>
          <button onClick={() => bay.browserAct('show', String(t.id))} title={t.url}>{t.agent && <i className="dot working" role="img" aria-label={`${t.agent} is using this tab`} />}{t.title || t.url}</button>
          <button className="close" aria-label={`Close ${t.title || t.url}`} onClick={() => bay.browserAct('close', String(t.id))}>×</button>
        </span>)}
        <button onClick={() => bay.browserAct('new')}>New tab</button>
      </div>
      <div className="browser-view" ref={view}>{!tabs.length && <p className="browser-note">Pages agents open show here, signed in as you signed in here. Open a new tab to browse yourself.</p>}</div>
    </div>
  )
}

/** A click or typing in the browser, waiting for Matt. */
export function BrowserAsk({ ask, name }: { ask: { id: string; text: string }; name: string }) {
  const [sent, setSent] = useState(false)
  const answer = (allow: boolean) => { setSent(true); void bay.ask('browser-allow', { ask: ask.id, allow }).catch(() => setSent(false)) }
  return (
    <section className="asks-you browser-ask" aria-label={`${name} asks to use the browser`}>
      <p>{ask.text}</p>
      <div><button className="main" disabled={sent} onClick={() => answer(true)}>Allow</button><button disabled={sent} onClick={() => answer(false)}>Don't allow</button></div>
    </section>
  )
}
