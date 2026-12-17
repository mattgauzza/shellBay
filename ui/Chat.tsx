import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import type { Said } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import type { Question } from './agentScreen.ts'
import { Reading } from './Reading.tsx'
import { answer, halt, onlyPictures, say, takePicture, useScreen } from './say.ts'
import { agentName } from './store.ts'
import { takeFocus } from './Terminal.tsx'
import { useUsed } from './Usage.tsx'

/** "waiting" goes out when the agent is ready. A command is never in the chat itself, so it only says that it was sent. */
type Sent = { text: string; at: number; state: 'waiting' | 'sent' | 'command' }
/** What was typed and not sent, and what the chat does not show yet. Kept while another session is on screen. */
const kept = new Map<string, { draft: string; sent: Sent[] }>()
const ADD = 'shellbay-add'
/** Puts text into the message of a chat on screen. */
export const addToMessage = (id: string, text: string) => window.dispatchEvent(new CustomEvent(ADD, { detail: { id, text } }))

const plain = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 300)
const last = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path
/** "claude-opus-5-5-20260101" as "Opus 5.5". */
const modelName = (m: string) => { const c = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(m); return c ? `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? `.${c[3]}` : ''}` : m.replace(/^gpt-/i, 'GPT-') }
function since(at: number) { const s = Math.max(0, Math.floor((Date.now() - at) / 1000)), m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : m ? `${m} min` : `${s} s` }

function Working({ from }: { from: number }) {
  const [, again] = useState(0)
  useEffect(() => { const t = setInterval(() => again((n) => n + 1), 1000); return () => clearInterval(t) }, [])
  return <p className="at-work" role="status"><i /><i /><i />Working<time>{since(from)}</time></p>
}

function Asks({ s, q, onTerminal }: { s: Session; q: Question; onTerminal(): void }) {
  const [busy, setBusy] = useState(false), [wrong, setWrong] = useState(false)
  const pick = async (n: number) => { setBusy(true); setWrong(!(await answer(s, q, n))); setBusy(false) }
  return (
    <section className="asks-you" aria-label={`${agentName(s)} asks`}>
      <pre>{q.about.join('\n')}</pre>
      {!q.many && <div>{q.choices.map((c, i) => /^type something/i.test(c.label) ? null : <button key={c.number} disabled={busy} onClick={() => void pick(i)}><kbd>{c.number}</kbd><span>{c.label}{c.more && <small>{c.more}</small>}</span></button>)}</div>}
      {wrong && <p role="alert">That did not go through. The question may have changed.</p>}
      <button className="link" onClick={onTerminal}>{q.many ? 'More than one can be picked. Answer in the terminal' : 'Answer in the terminal'}</button>
    </section>
  )
}

type Props = { session: Session; branch: string | null; /** It was asked to continue, and has not started yet. */ starting: boolean; lost: boolean; /** Goes on with a chat that stopped. Null when it cannot. */ onWake: (() => void) | null; onTerminal(): void; /** Opens a copy of the chat beside it. */ onSide?(): void }

/** A chat as messages with a box to type in. The agent still runs in its terminal, which is behind this page. */
export function Chat({ session: s, branch, starting, lost, onWake, onTerminal, onSide }: Props) {
  const was = kept.get(s.id), [draft, setDraft] = useState(was?.draft ?? ''), [sent, setSent] = useState<Sent[]>(was?.sent ?? []), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false), [odd, setOdd] = useState(false)
  const ended = s.endedAt !== null, name = agentName(s), now = useScreen(s, ended), used = useUsed(s), field = useRef<HTMLTextAreaElement>(null), alive = useRef(true)
  kept.set(s.id, { draft, sent })
  const working = !ended && (s.status === 'working' || s.status === 'quiet'), listens = now.box !== null, pictures = now.box && onlyPictures(now.box) ? now.box.match(/\[/g)!.length : 0

  useEffect(() => { alive.current = true; takeFocus(() => field.current?.focus()); return () => { alive.current = false } }, [])
  const put = (text: string) => {
    const f = field.current, at = f?.selectionStart ?? draft.length, to = f?.selectionEnd ?? at
    setDraft((d) => { const before = d.slice(0, at); return `${before}${before && !/\s$/.test(before) ? ' ' : ''}${text}${d.slice(to)}` })
    f?.focus()
  }
  const latest = useRef(put); latest.current = put
  useEffect(() => {
    const add = (e: Event) => { const d = (e as CustomEvent).detail; if (d.id === s.id) latest.current(d.text) }
    window.addEventListener(ADD, add)
    return () => window.removeEventListener(ADD, add)
  }, [s.id])

  // something that is neither a box nor a list of answers. A moment without either is normal while it draws.
  const strange = !ended && now.any && !listens && !now.question
  useEffect(() => { setOdd(false); if (!strange) return; const t = setTimeout(() => setOdd(true), 2500); return () => clearTimeout(t) }, [strange])

  const giveBack = (text: string, why: string) => { setDraft((d) => (d.trim() ? `${text}\n${d}` : text)); setWrong(why) }
  const go = async (m: Sent) => {
    setBusy(true)
    const no = await say(s, m.text)
    if (!alive.current) { const k = kept.get(s.id)!; kept.set(s.id, { draft: no ? m.text : k.draft, sent: k.sent.flatMap((x) => (x !== m ? x : no ? [] : { ...x, state: 'sent' as const })) }); return }
    setBusy(false)
    setSent((l) => l.flatMap((x) => (x !== m ? x : no ? [] : { ...x, at: Date.now(), state: x.text.startsWith('/') ? 'command' as const : 'sent' as const })))
    if (no) giveBack(m.text, no === 'asks' ? `${name} is asking something. Answer that first.` : no === 'typed' ? 'There is text in the terminal that was not sent. Send or delete it there first.' : 'It could not be sent. Look at the terminal, because part of it may be there.')
  }
  const next = sent.find((m) => m.state === 'waiting')
  useEffect(() => { if (next && listens && !busy && !ended && !lost) void go(next) }, [next, listens, busy, ended, lost])

  const can = (!!draft.trim() || pictures > 0) && !next && !busy && !lost && !now.question && !odd && (!ended || !!onWake)
  const send = () => {
    if (!can) return
    setWrong('')
    setSent((l) => [...l.filter((m) => m.state !== 'command'), { text: draft.trim(), at: Date.now(), state: 'waiting' }])
    setDraft('')
    if (ended && !starting) onWake!()
  }
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); send() }
    else if (e.key === 'Escape' && working && listens) { e.preventDefault(); halt(s) }
  }
  const paste = (e: ClipboardEvent) => {
    if (e.clipboardData.getData('text') || ![...e.clipboardData.items].some((i) => i.type.startsWith('image/'))) return
    e.preventDefault()
    if (listens) takePicture(s); else setWrong(`${name} cannot take a picture right now.`)
  }
  // the chat has it by now, in the words that were sent or joined with others
  const settle = (said: Said[]) => setSent((l) => {
    const yours = said.filter((x) => x.who === 'you')
    const left = l.filter((m) => m.state !== 'sent' || !yours.some((y) => y.at >= m.at - 10_000 && (plain(y.text).includes(plain(m.text)) || (!working && y.at >= m.at))))
    return left.length === l.length ? l : left
  })
  const hint = lost ? 'Connecting to your sessions again' : now.question ? 'Answer the question above first' : ended ? (onWake ? 'Send a message to continue this chat' : 'This session has ended') : `Message ${name}`
  // a copy has nothing of its own until something is said in it
  const copied = s.started ? undefined : /--resume ([0-9a-f-]{36}) --fork-session$/.exec(s.command)?.[1]
  const full = used?.fits && used.context !== null ? Math.round((used.context / used.fits) * 100) : null
  return (
    <Reading agent={s.agent} chatId={copied ?? s.chatId!} title={s.title} live={!ended} soon={working || sent.some((m) => m.state === 'sent')} fresh={!s.started && !copied} look={`${s.status} ${sent.length}`} jump={sent.length ? sent.at(-1)!.at : 0} bare onSaid={settle} onSide={onSide} onFile={(f) => bay.openFile(s.id, f)}
      tail={<>
        {sent.map((m) => m.state === 'command' ? <p key={m.at} className="went">Sent {m.text.split(/\s/)[0]}. What it answers is in the <button className="link" onClick={onTerminal}>terminal</button>.</p> : <article key={m.at} className="you"><p className="asis">{m.text || 'A picture'}</p>{m.state === 'waiting' && <footer className="stays"><i className="spin" />{ended || starting || !listens ? `Goes out when ${name} is ready` : 'Sending'}</footer>}</article>)}
        {now.question ? <Asks key={now.question.key} s={s} q={now.question} onTerminal={onTerminal} /> : odd ? <section className="asks-you"><p>{name} shows something that only works in the terminal.</p><button onClick={onTerminal}>Open the terminal</button></section> : working && <Working from={s.movedAt ?? s.createdAt} />}
      </>}
      foot={<div className="composer">
        {wrong && <p role="alert">{wrong} <button className="link" onClick={onTerminal}>Open the terminal</button></p>}
        <div onClick={(e) => { if (e.target === e.currentTarget) field.current?.focus() }}>
          {pictures > 0 && <em>{pictures === 1 ? '1 picture' : `${pictures} pictures`} added</em>}
          <textarea ref={field} rows={1} value={draft} placeholder={hint} aria-label={`Message ${name}`} disabled={ended && !onWake} onChange={(e) => { setDraft(e.target.value); setWrong('') }} onKeyDown={keys} onPaste={paste} />
          <span>
            <button className="icon" aria-label="Add files" title="Add files. Their names go into the message" onClick={() => void bay.pickFiles(s.cwd).then((l) => { if (l.length) put(`${l.map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(' ')} `) })}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 3v10M3 8h10" /></svg></button>
            {working && !draft.trim() && listens ? <button className="icon go" aria-label="Stop" title="Stop what it is doing (Esc)" onClick={() => halt(s)}><svg viewBox="0 0 16 16" aria-hidden><rect x="4.500" y="4.500" width="7" height="7" rx="1.500" /></svg></button>
              : <button className="icon go" aria-label="Send" title="Send (Enter)" disabled={!can} onClick={send}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 13V3.500M4 7.500l4-4 4 4" /></svg></button>}
          </span>
        </div>
        <footer><span title={s.cwd}>{last(s.cwd)}</span>{branch && <span title="Branch">{branch}</span>}<i />{used?.model && <span>{modelName(used.model)}</span>}{full !== null && <span title="How full the chat's context is">{full}% full</span>}</footer>
      </div>} />
  )
}
