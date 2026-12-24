import { useEffect, useRef, useState } from 'react'
import type { ChromeProfile } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { useStore } from './store.ts'

const PROFILE = 'browser profile'

/** The Browser tab: Matt's own Chrome, kept over this part of the side panel, where the chat's agent opens pages while he watches. */
export function Browser({ session }: { session: Session }) {
  const { browser } = useStore(), state = browser?.state ?? 'none', box = useRef<HTMLDivElement>(null)
  const [profiles, setProfiles] = useState<ChromeProfile[] | null>(null), [error, setError] = useState('')
  const [pick, setPick] = useState(() => localStorage.getItem(PROFILE) ?? '')
  useEffect(() => { void bay.browserProfiles().then(setProfiles, () => setProfiles([])) }, [])

  // Chrome goes where this box is, and steps aside while a menu or dialog is open over the page
  useEffect(() => {
    if (state !== 'in-panel') return
    const el = box.current!
    const send = () => { const r = el.getBoundingClientRect(); bay.browserPlace(r.left, r.top, r.width, r.height, !document.body.dataset.over && r.width > 0 && r.height > 0) }
    const sized = new ResizeObserver(send), marked = new MutationObserver(send)
    sized.observe(el); marked.observe(document.body, { attributes: true, attributeFilter: ['data-over'] })
    addEventListener('resize', send)
    send()
    return () => { sized.disconnect(); marked.disconnect(); removeEventListener('resize', send); bay.browserPlace(0, 0, 0, 0, false) }
  }, [state])
  // this chat's own tab comes to the front
  useEffect(() => { if (state === 'in-panel') void bay.ask('browser-focus', { chat: session.id }).catch(() => {}) }, [session.id, state])

  const chosen = pick && profiles?.some((p) => p.dir === pick) ? pick : profiles?.[0]?.dir ?? ''
  const open = (dir: string) => { localStorage.setItem(PROFILE, dir); setError(''); void bay.browserOpen(dir).catch((e: Error) => setError(e.message)) }
  const name = profiles?.find((p) => p.dir === browser?.profile)?.name ?? 'Chrome'

  if (state === 'in-panel') return (
    <div className="browser">
      <div className="browser-bar"><span title={`Chrome, ${name}`}>{name}</span><button onClick={() => void bay.browserPopOut()}>Pop out</button></div>
      <div className="browser-view" ref={box} />
    </div>
  )
  return (
    <div className="browser scroll">
      {state === 'opening' ? <p className="browser-note" role="status">Opening Chrome</p>
        : state === 'popped' ? <div className="browser-note"><p>Chrome is in its own window.</p><button onClick={() => void bay.browserBack()}>Back in the panel</button></div>
        : state === 'no-extension' ? <div className="browser-note"><p>shellBay can't control this profile yet. Add its extension in this profile, then open Chrome here again.</p><button className="main" onClick={() => void bay.browserAdd(browser?.profile ?? chosen)}>Add shellBay to this profile</button><button onClick={() => open(browser?.profile ?? chosen)}>Open Chrome here</button></div>
        : <div className="browser-note">
          <p>{state === 'closed' ? 'Chrome was closed.' : 'Your own Chrome, signed in as usual. Agents open their pages here while you watch, and you can take over at any time.'}</p>
          {profiles === null ? null : profiles.length === 0 ? <p className="error">Chrome isn't installed on this PC, or has no profiles yet.</p> : <>
            <fieldset className="profiles"><legend>Profile</legend>
              {profiles.map((p) => <label key={p.dir}><input type="radio" name="profile" checked={chosen === p.dir} onChange={() => setPick(p.dir)} /><span><b>{p.name}</b>{p.email && <span>{p.email}</span>}</span></label>)}
            </fieldset>
            <button className="main" onClick={() => open(chosen)}>Open Chrome here</button>
          </>}
          {error && <p className="error" role="alert">{error}</p>}
        </div>}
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
