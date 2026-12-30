import { size } from './size.ts'
import { useEffect, useRef, useState } from 'react'
import type { BrowserTab } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { address } from './address.ts'
import { useStore } from './store.ts'
import { WindowButtons } from './WindowButtons.tsx'

/** What a web page's tab is called. A blank page is a new tab. */
const pageName = (t: BrowserTab) => (t.url === 'about:blank' && (!t.title || t.title === t.url) ? 'New tab' : t.title || t.url)

/** The web pages of a chat: its own and those its agent uses. Another chat's never show. */
export const pagesOf = (all: BrowserTab[] | undefined, chat: string | null | undefined) => (all ?? []).filter((t) => !t.chats.length || (!!chat && t.chats.includes(chat)))

/** A web page's tab, among the side panel's tabs or in the browser's own window: its picture, or a dot while an agent uses it, and its close button. */
export function PageTab({ t, on, onPick }: { t: BrowserTab; on: boolean; onPick(): void }) {
  return (
    <span className="browser-tab" data-on={on || undefined}>
      <button className="name" aria-pressed={on} onClick={onPick} title={pageName(t) === t.url ? t.url : `${pageName(t)}\n${t.url}`}>
        {t.agent ? <i className="dot working" role="img" aria-label={`${t.agent} is using this tab`} /> : t.icon ? <img src={t.icon} alt="" onError={(e) => { e.currentTarget.hidden = true }} /> : null}
        <span>{t.loading && !t.title ? 'Loading' : pageName(t)}</span>
      </button>
      <button className="close" aria-label={`Close ${pageName(t)}`} title="Close this tab" onClick={() => bay.browserAct('close', String(t.id))}>×</button>
    </span>
  )
}

/** Opens a blank web page tab for a chat. */
export function NewPage({ chat, onOpen }: { chat: string | null; onOpen?(): void }) {
  return <button className="new-page" aria-label="New tab" title="New tab" onClick={() => { bay.browserAct('new-for', chat ?? ''); onOpen?.() }}>+</button>
}

/** The browser view: shellBay's own browser, with its own sign-ins, where agents open pages while the person watches. The showing tab is a window of its own that lies over the empty part here. */
export function Browser({ session, alone = false }: { session: Session | null; /** In the window of its own it popped out into. */ alone?: boolean }) {
  const { browser } = useStore(), view = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null)
  // popped out, it shows the pages of the chat it was last shown for
  const chat = session?.id ?? browser?.looking ?? null, tabs = pagesOf(browser?.tabs, chat), showing = tabs.find((t) => t.id === browser?.showing) ?? null
  const [typed, setTyped] = useState<string | null>(null), [covered, setCovered] = useState(false), away = !!browser?.popped && !alone

  // this chat's tab comes forward when its panel shows
  const chatNow = useRef(session?.id); chatNow.current = session?.id
  useEffect(() => { if (session) bay.browserAct('look', session.id) }, [session?.id])
  // the showing tab goes where the empty part is. While a menu or dialog lies over it, a picture of the page takes its place
  useEffect(() => {
    const el = view.current
    if (!el) return
    let was = '', frame = 0, free = true
    const put = () => {
      const r = el.getBoundingClientRect(), hidden = document.body.dataset.over || !(r.width > 0 && r.height > 0)
      const now = !hidden && [...el.querySelectorAll('*'), el].includes(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as Element)
      const key = JSON.stringify([r.left, r.top, r.width, r.height, now, size()])
      if (key === was) return
      was = key
      const by = size() / 100 // the page's pixels grow with it, and the tab is placed on the window
      bay.browserPlace(r.left * by, r.top * by, r.width * by, r.height * by, now)
      if (free && !now) { setCovered(true); bay.browserAct('still') }
      if (now) setCovered(false)
      free = now
    }
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(put) }
    const sized = new ResizeObserver(soon), marked = new MutationObserver(soon)
    sized.observe(el); marked.observe(document.body, { attributes: true, attributeFilter: ['data-over'] })
    // another window may have taken the tabs; coming back to this one brings them back
    const again = () => { if (chatNow.current) bay.browserAct('look', chatNow.current); was = ''; soon() }
    addEventListener('resize', soon)
    addEventListener('focus', again)
    put()
    return () => { cancelAnimationFrame(frame); sized.disconnect(); marked.disconnect(); removeEventListener('resize', soon); removeEventListener('focus', again); bay.browserPlace(0, 0, 0, 0, false) }
  }, [away])
  // the showing tab is in sight in the tab row
  useEffect(() => { row.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [showing?.id])

  const go = () => {
    if (!typed?.trim() || !browser) return
    const to = address(typed, browser.search)
    bay.browserAct(showing ? 'go' : 'new', to)
    setTyped(null)
  }
  if (browser?.popped && !alone) return <Away />
  return (
    <div className="browser">
      {/* in the side panel the page tabs are among the panel's own tabs */}
      {alone && <div className="browser-tabs" role="group" aria-label="Web pages" ref={row}>
        {tabs.map((t) => <PageTab key={t.id} t={t} on={t.id === showing?.id} onPick={() => bay.browserAct('show', String(t.id))} />)}
        <NewPage chat={chat} />
      </div>}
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
    <section className="asks-you browser-ask" aria-label={`${name} asks you`}>
      <p>{ask.text}</p>
      <div><button className="main" disabled={sent} onClick={() => answer(true)}>Allow</button><button disabled={sent} onClick={() => answer(false)}>Don't allow</button></div>
    </section>
  )
}
