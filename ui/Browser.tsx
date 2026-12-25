import { useEffect, useRef, useState } from 'react'
import type { Session } from '../shared/types.ts'
import { address } from './address.ts'
import { useStore } from './store.ts'
import { WindowButtons } from './WindowButtons.tsx'

/** The Browser tab: shellBay's own browser, with its own sign-ins, where agents open pages while the person watches. The showing tab is a window of its own that lies over the empty part here. */
export function Browser({ session, alone = false }: { session: Session | null; /** In the window of its own it popped out into. */ alone?: boolean }) {
  const { browser } = useStore(), view = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null)
  const tabs = browser?.tabs ?? [], showing = tabs.find((t) => t.id === browser?.showing) ?? null
  const [typed, setTyped] = useState<string | null>(null), [covered, setCovered] = useState(false), away = !!browser?.popped && !alone

  // this chat's tab comes forward when its panel shows
  useEffect(() => { if (session) bay.browserAct('look', session.id) }, [session?.id])
  // the showing tab goes where the empty part is. While a menu or dialog lies over it, a picture of the page takes its place
  useEffect(() => {
    const el = view.current
    if (!el) return
    let was = '', frame = 0, free = true
    const put = () => {
      const r = el.getBoundingClientRect(), hidden = document.body.dataset.over || !(r.width > 0 && r.height > 0)
      const now = !hidden && [...el.querySelectorAll('*'), el].includes(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as Element)
      const key = JSON.stringify([r.left, r.top, r.width, r.height, now])
      if (key === was) return
      was = key
      bay.browserPlace(r.left, r.top, r.width, r.height, now)
      if (free && !now) { setCovered(true); bay.browserAct('still') }
      if (now) setCovered(false)
      free = now
    }
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(put) }
    const sized = new ResizeObserver(soon), marked = new MutationObserver(soon)
    sized.observe(el); marked.observe(document.body, { attributes: true, attributeFilter: ['data-over'] })
    // another window may have taken the tabs; coming back to this one brings them back
    const again = () => { was = ''; soon() }
    addEventListener('resize', soon)
    addEventListener('focus', again)
    put()
    return () => { cancelAnimationFrame(frame); sized.disconnect(); marked.disconnect(); removeEventListener('resize', soon); removeEventListener('focus', again); bay.browserPlace(0, 0, 0, 0, false) }
  }, [away])
  // the showing tab is in sight in the tab row
  useEffect(() => { row.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [showing?.id])

  const go = () => {
    if (!typed?.trim() || !browser) return
    const to = address(typed, browser.search)
    bay.browserAct(showing ? 'go' : 'new', to)
    setTyped(null)
  }
  const name = (t: { title: string; url: string }) => (t.url === 'about:blank' && (!t.title || t.title === t.url) ? 'New tab' : t.title || t.url)

  if (browser?.popped && !alone) return <Away />
  return (
    <div className="browser">
      <div className="browser-tabs" role="tablist" aria-label="Browser tabs" ref={row}>
        {tabs.map((t) => <span key={t.id} className="browser-tab" role="tab" aria-selected={t.id === showing?.id}>
          <button className="name" onClick={() => bay.browserAct('show', String(t.id))} title={t.url}>
            {t.agent ? <i className="dot working" role="img" aria-label={`${t.agent} is using this tab`} /> : t.icon ? <img src={t.icon} alt="" onError={(e) => { e.currentTarget.hidden = true }} /> : null}
            <span>{t.loading && !t.title ? 'Loading' : name(t)}</span>
          </button>
          <button className="close" aria-label={`Close ${name(t)}`} title="Close this tab" onClick={() => bay.browserAct('close', String(t.id))}>×</button>
        </span>)}
        <button className="new" onClick={() => bay.browserAct('new')}>New tab</button>
      </div>
      <div className="browser-bar">
        <button disabled={!showing} onClick={() => bay.browserAct('back')}>Back</button>
        <button disabled={!showing} onClick={() => bay.browserAct('forward')}>Forward</button>
        <button disabled={!showing} onClick={() => bay.browserAct('reload')}>Reload</button>
        <input className="browser-address" aria-label="Address, or words to search" spellCheck={false} placeholder="Type an address, or words to search"
          value={typed ?? (showing && showing.url !== 'about:blank' ? showing.url : '')}
          onChange={(e) => setTyped(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => setTyped(null)}
          onKeyDown={(e) => { if (e.key === 'Enter') go(); else if (e.key === 'Escape') { setTyped(null); e.currentTarget.blur() } }} />
        {alone ? <button onClick={() => void bay.browserBack()}>Back in the panel</button> : <button onClick={() => void bay.browserPopOut()}>Pop out</button>}
      </div>
      {showing?.agent && <p className="browser-agent" role="status">
        {showing.stopped ? <span>{showing.agent} can't use this tab until its turn ends.</span> : <><span>{showing.agent} is using this tab.</span><button onClick={() => bay.browserAct('stop-agent', String(showing.id))}>Stop the agent here</button></>}
      </p>}
      {browser?.download && <p className="browser-download" role="status"><span>Downloaded {browser.download.name}</span><button onClick={() => bay.browserAct('show-download')}>Show in folder</button></p>}
      <div className="browser-view" ref={view}>
        {covered && browser?.still && !browser.shown ? <img src={browser.still} alt="" />
          : !tabs.length && <p className="browser-note">Pages agents open show here, signed in as you signed in here. Open a new tab to browse yourself.</p>}
      </div>
    </div>
  )
}

/** The side panel while the browser is out in a window of its own. */
function Away() {
  return <div className="browser"><div className="browser-note"><p>The browser is in its own window.</p><button onClick={() => void bay.browserBack()}>Back in the panel</button></div></div>
}

/** A shellBay window that shows only the browser, popped out of the side panel. Closing it puts the browser back. */
export function BrowserWindow() {
  return (
    <div className="browser-window">
      <div className="bar"><h1>Browser</h1><WindowButtons /></div>
      <Browser session={null} alone />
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
