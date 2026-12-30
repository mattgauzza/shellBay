import { useInputDraft } from './InputTrial.tsx'
import { SwitchProject } from './ProjectPicker.tsx'
import { Crab } from './Crab.tsx'
import { modeWaits, type Doing } from './agentScreen.ts'
import { FILE, whereAre } from './where.ts'
import { keepOne } from './keep.ts'
import { quoteToIdea, typedIn } from './ideas.ts'
import { useCallback, useLayoutEffect, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import type { Said } from '../shared/bridge.ts'
import { lastTold, soFar, workingSince } from './turn.ts'
import type { Session } from '../shared/types.ts'
import { AgentPage } from './AgentPage.tsx'
import type { Question } from './agentScreen.ts'
import { Picture, Reading, ShellRun, type Rewind } from './Reading.tsx'
import { answer, answerMany, answerText, halt, onlyPictures, printedBy, say, ticked, turnMode, useScreen, type Look } from './say.ts'
import { stillLive, useEngine, type Engine, type Step } from './engine.ts'
import { Approval, Questions } from './Approval.tsx'
import { BrowserAsk } from './Browser.tsx'
import { EngineMenus } from './EngineMenus.tsx'
import { attach, attachQuote, stillIn, tagged, wordsOf, type Attached, cutTag, overTag } from './attach.ts'
import { agentName, current } from './store.ts'
import { named } from './suggest.ts'
import { Suggestions } from './Suggestions.tsx'
import { ChangeCard } from './Change.tsx'
import { Context, Limits } from './Limits.tsx'
import { hasReturned, takeReturned, usePostbox, wakingUp, type Sent } from './postbox.ts'
import { runHere, shellParts, stopRun, useRuns, withRuns, shellWords } from './shellmode.ts'
import { takeFocus } from './Terminal.tsx'
import { useLimits, useUsed } from './Usage.tsx'
import { EFFORTS, MODES, useSuggest, type Other } from './useSuggest.tsx'

/** An engine session's state, as the chat reads a terminal's screen: it always takes a message while it runs. */
const engineLook = (e: Engine, ended: boolean): Look => ({ box: ended ? null : '', question: null, any: true, mode: null, page: null, suggestion: null, doing: e.step ? { thinking: false, tokens: null, step: { tool: e.step.tool, about: e.step.about } } : null, draft: e.reply || null, plan: null })

/** What was typed and not sent, and what the chat does not show yet. Kept while another session is on screen. */
type Draft = { draft: string; files?: Attached[] }
// what is typed in each chat and not sent yet. It is kept when shellBay closes, so it is there when it opens again
const DRAFTS = 'drafts', DRAFTS_KEPT = 100
const kept = new Map<string, Draft>((() => { try { return Object.entries(JSON.parse(localStorage.getItem(DRAFTS) ?? '{}') as Record<string, Draft>) } catch { return [] } })())
let saving: ReturnType<typeof setTimeout> | undefined
const saveDrafts = () => { clearTimeout(saving); saving = undefined; try { localStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries([...kept].slice(-DRAFTS_KEPT)))) } catch { /* full: it stays for this time */ } }
addEventListener('pagehide', () => { if (saving) saveDrafts() })
/** How far down the box a place in its text shows, counting the rows a long line wraps onto. */
function rowOf(t: HTMLTextAreaElement, at: number): number {
  const m = document.createElement('div'), cs = getComputedStyle(t)
  for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight', 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth', 'boxSizing', 'tabSize', 'wordSpacing'] as const) m.style[k] = cs[k]
  Object.assign(m.style, { position: 'fixed', visibility: 'hidden', left: '-9999px', top: '0', width: `${t.offsetWidth}px`, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' })
  m.textContent = t.value.slice(0, at)
  const mark = m.appendChild(document.createElement('span')); mark.textContent = '\u200b'
  document.body.appendChild(m)
  const top = mark.offsetTop
  m.remove()
  return top
}
function keep(id: string, d: Draft) {
  const was = kept.get(id)
  if (was?.draft === d.draft && was.files === d.files) return
  // the latest last, so the oldest are left out when there are too many
  kept.delete(id)
  if (d.draft.trim() || d.files?.length) kept.set(id, d)
  if (!was && !kept.has(id)) return
  clearTimeout(saving); saving = setTimeout(saveDrafts, 400)
}
/** A copy of a pasted or dropped file, where the agent can read it. */
const ADD = 'shellbay-add'
/** Puts text into the message of a chat that is not on screen yet, such as one that is starting. */
export const startWith = (id: string, text: string) => keep(id, { draft: text })
/** Puts text into the message of a chat on screen. */
export const addToMessage = (id: string, text: string) => window.dispatchEvent(new CustomEvent(ADD, { detail: { id, text } }))

const whole = (t: string) => t.replace(/\s+/g, ' ').trim(), plain = (t: string) => whole(t).slice(0, 300)
const last = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path
/** "claude-opus-5-5-20260101" as "Opus 5.5". */
const modelName = (m: string) => { const c = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(m); return c ? `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? `.${c[3]}` : ''}` : m.replace(/^gpt-/i, 'GPT-') }
function since(at: number) { const s = Math.max(0, Math.floor((Date.now() - at) / 1000)), m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : m ? `${m} min` : `${s} s` }

/** How each of Claude's steps reads while it runs. */
const PENCIL = <svg viewBox="0 0 16 16" aria-hidden><path d="M10.500 2.500l3 3-8 8H2.500v-3z M9 4l3 3" /></svg>
const BIN = <svg viewBox="0 0 16 16" aria-hidden><path d="M2.500 4.500h11 M6 4.500V3h4v1.500 M4 4.500l.700 9h6.600l.700-9 M6.700 7v4.500 M9.300 7v4.500" /></svg>
const RUNS: Record<string, string> = { Bash: 'Running a command', PowerShell: 'Running a command', Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', Grep: 'Searching', Glob: 'Looking for files', WebFetch: 'Reading a web page', WebSearch: 'Searching the web', Task: 'Asking a helper agent', Agent: 'Asking a helper agent', TodoWrite: 'Updating the to-do list' }
function Working({ from, helping, doing }: { from: number | null; helping?: Helping; doing?: Doing | null }) {
  const [, again] = useState(0)
  useEffect(() => { const t = setInterval(() => again((n) => n + 1), 1000); return () => clearInterval(t) }, [])
  // how long the step it runs has been running, from when it was first seen
  const stepKey = doing?.step ? `${doing.step.tool} ${doing.step.about}` : null, stepAt = useRef<{ key: string | null; at: number }>({ key: null, at: 0 })
  if (stepAt.current.key !== stepKey) stepAt.current = { key: stepKey, at: Date.now() }
  return <p className="at-work" role="status"><svg className="lap" viewBox="6 0 35 20" aria-hidden="true"><path d="M-4 12.500C3 10.500 7 10 11 12.500C15.500 15.500 18 18.500 24 18C30 17.500 31 13 36 11.500C40 10.300 43 11.500 50 12.500" /><path d="M-4 12.500C3 10.500 7 10 11 12.500C15.500 15.500 18 18.500 24 18C30 17.500 31 13 36 11.500C40 10.300 43 11.500 50 12.500" /><path d="M-4 12.500C3 10.500 7 10 11 12.500C15.500 15.500 18 18.500 24 18C30 17.500 31 13 36 11.500C40 10.300 43 11.500 50 12.500" /></svg>Working{from !== null && <time>{since(from)}</time>}{doing?.thinking && <span className="doing-what">Thinking</span>}{doing?.tokens && <span className="doing-what">{doing.tokens}</span>}<Helpers h={helping} />{doing?.step && <span className="doing-step"><Crab /><span className="what">{RUNS[doing.step.tool] ?? doing.step.tool}{doing.step.about && ':'}</span>{doing.step.about && <><code>{doing.step.about}</code></>}<time className="took">{since(stepAt.current.at)}</time></span>}</p>
}

/** What a turn that is still going has done so far, as one line that opens to each step and what it printed. */
function TurnSteps({ steps }: { steps: Step[] }) {
  const label = soFar(steps)
  if (!label) return null
  return (
    <details className="steps turn-steps"><summary>{label} so far</summary>
      {steps.map((x) => (
        <figure key={x.n} className={x.failed ? 'failed' : undefined}>
          <figcaption><b>{RUNS[x.tool] ?? x.tool}</b>{!x.done && ' now'}{x.failed && ' failed'}</figcaption>
          {x.about && <pre className="ran"><code>{x.about}</code></pre>}
          {x.out && <pre className="out-text">{x.out.length > 3000 ? `…${x.out.slice(-3000)}` : x.out}</pre>}
        </figure>
      ))}
    </details>
  )
}

/** The agents it started that are still at work, and a way to see them. */
type Helping = { working: number; onOpen(): void }
const Helpers = ({ h }: { h?: Helping }) => h && h.working > 0 ? <button className="link helping" title="See what each agent is doing" onClick={h.onOpen}>{h.working === 1 ? '1 agent working' : `${h.working} agents working`}</button> : null

const TYPED = /^type something/i
function Asks({ s, q, onTerminal }: { s: Session; q: Question; onTerminal(): void }) {
  const [busy, setBusy] = useState(false), [wrong, setWrong] = useState(false), [words, setWords] = useState('')
  const [tick, setTick] = useState<number[]>(() => q.choices.flatMap((c, i) => (ticked(c.label) ? [i] : [])))
  const run = async (go: () => Promise<boolean>) => { setBusy(true); setWrong(!(await go())); setBusy(false) }
  const typed = q.choices.findIndex((c) => TYPED.test(c.label))
  const label = (t: string) => t.replace(/^\[[ x✓√✔]\]\s*/i, '')
  return (
    <section className="asks-you" aria-label={`${agentName(s)} asks`}>
      {/* the whole change it asks to make, which its screen may not have room for */}
      {s.asking?.change && <ChangeCard said={{ who: 'file', text: s.asking.file, change: s.asking.change, at: 0 }} undone={false} />}
      <pre>{s.asking?.change ? q.about.filter((l) => /\?\s*$/.test(l)).join('\n') || q.about.at(-1) : q.about.filter((l) => !/\s{2,}Submit\s*$/.test(l)).join('\n')}</pre>
      {q.many
        ? <fieldset className="ticks" disabled={busy}>{q.choices.map((c, i) => TYPED.test(label(c.label)) ? null : <label key={c.number}><input type="checkbox" checked={tick.includes(i)} onChange={(e) => setTick((l) => (e.target.checked ? [...l, i] : l.filter((x) => x !== i)))} /><span>{label(c.label)}{c.more && <small>{c.more}</small>}</span></label>)}<button onClick={() => void run(() => answerMany(s, q, tick))}>Next</button></fieldset>
        : <div>{q.choices.map((c, i) => i === typed ? null : <button key={c.number} disabled={busy} onClick={() => void run(() => answer(s, q, i))}><kbd>{c.number}</kbd><span>{c.label}{c.more && <small>{c.more}</small>}</span></button>)}</div>}
      {!q.many && typed >= 0 && <form className="type-answer" onSubmit={(e) => { e.preventDefault(); if (words.trim()) void run(() => answerText(s, q, typed, words.trim())) }}><input type="text" value={words} disabled={busy} placeholder="Or type your own answer" aria-label="Your own answer" onChange={(e) => setWords(e.target.value)} /><button disabled={busy || !words.trim()}>Send answer</button></form>}
      {wrong && <p role="alert">That did not go through. The question may have changed.</p>}
      <button className="link" onClick={onTerminal}>Answer in the terminal</button>
    </section>
  )
}

type Props = { known: import('../shared/bridge.ts').Project[]; session: Session; branch: string | null; /** It was asked to continue, and has not started yet. */ starting: boolean; lost: boolean; /** Goes on with a chat that stopped. Null when it cannot. */ onWake: (() => void) | null; onTerminal(): void; /** Opens a copy of the chat beside it. */ onSide?(): void; /** Starts a session with a copy of the chat up to a message. */ onFork?(at: number): void; /** Starts a chat the agent offered. */ onOffer?(title: string, prompt: string): Promise<void>; /** Shows what changed in the project. */ onReview?(): void; /** Agents it started that are at work. */ helping?: Helping; /** Shows all it used in the side panel. */ onUsage?(): void; /** Other sessions it can be told about, the latest first. */ others(): Other[]; /** Goes back to before one of your messages. */ onRewind?(r: Rewind): void; onError(text: string): void }

/** A chat as messages with a box to type in. The agent still runs in its terminal, which is behind this page. */
export function Chat({ known, session: s, branch, starting, lost, onWake, onTerminal, onSide, onFork, onOffer, onReview, helping, onUsage, others, onRewind, onError }: Props) {
  const was = kept.get(s.id), [draft, setDraft] = useState(was?.draft ?? ''), [wrong, setWrong] = useState(''), [odd, setOdd] = useState(false), [at, setAt] = useState(draft.length)
  const [switching, setSwitching] = useState(false)
  const ended = s.endedAt !== null, name = agentName(s), engine = useEngine(s.engine ? s.id : null), screen = useScreen(s, ended || !!s.engine), now = s.engine ? engineLook(engine, ended) : screen, used = useUsed(s), field = useRef<HTMLTextAreaElement>(null), marks = useRef<HTMLDivElement>(null), alive = useRef(true)
  // a new mode chosen while Codex works, which it takes from the next message
  const [modeLater, setModeLater] = useState(false)
  useEffect(() => { if (s.status !== 'working' && s.status !== 'needs-you') setModeLater(false) }, [s.status])
  const [files, setFiles] = useState<Attached[]>(was?.files ?? []), filesNow = useRef(files); filesNow.current = files
  const replaceDraft = useCallback((next: string) => {
    setDraft(next); setAt(next.length); setWrong(''); field.current?.focus()
  }, [])
  useInputDraft(s.id, s.engine && !s.remote && !files.length && !draft.startsWith('!') ? draft : '', replaceDraft)
  const { sent, setSent, busy } = usePostbox(s.id)
  // the last words of its that are saved, so what it is writing shows only until they are
  const [saidLast, setSaidLast] = useState('')
  keep(s.id, { draft, files })
  const working = !ended && (s.status === 'working' || s.status === 'quiet'), listens = now.box !== null, pictures = now.box && onlyPictures(now.box) ? now.box.match(/\[/g)!.length : 0

  // an older keeper does not say when the work began, so what was seen here counts.
  // Only the end of a chat is read: a message that long work pushed out of it still counts
  const [told, setTold] = useState<Said[]>([]), began = useRef(0), before = useRef(working)
  if (working !== before.current) { before.current = working; if (working) began.current = Date.now() }

  // a change the agent would not make is said, and its menus show what it kept
  useEffect(() => { if (engine.refused) setWrong(`${name} did not change that. ${engine.refused.why}`) }, [engine.refused, name])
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
  useEffect(() => { setOdd(false); if (!strange) return; const t = setTimeout(() => setOdd(true), sent.at(-1)?.state === 'command' ? 500 : 2500); return () => clearTimeout(t) }, [strange])

  // what a command answered comes a moment after it, and again when a page of it was closed
  const asked = sent.at(-1)?.state === 'command' ? sent.at(-1)! : null
  useEffect(() => {
    if (!asked || !listens || working) return
    const look = () => { const printed = printedBy(s, asked.text); if (printed) setSent((l) => (l.some((m) => m.at === asked.at && m.printed !== printed) ? l.map((m) => (m.at === asked.at ? { ...m, printed } : m)) : l)) }
    const all = [700, 2000, 5000].map((ms) => setTimeout(look, ms))
    return () => all.forEach(clearTimeout)
  }, [asked?.at, listens, working])
  // a chat with no terminal answers a command in its reply, which is kept with the command
  useEffect(() => {
    if (!s.engine || !asked || asked.printed || engine.working || !engine.reply.trim()) return
    const printed = engine.reply.trim()
    setSent((l) => l.map((m) => (m.at === asked.at ? { ...m, printed } : m)))
  }, [asked?.at, engine.working, engine.reply])

  const giveBack = (m: Sent, why: string) => { setDraft((d) => (d.trim() ? `${m.text}\n\n${d}` : m.text)); setFiles((l) => [...l, ...(m.files ?? []).filter((a) => !l.some((x) => x.tag === a.tag))]); setWrong(why) }
  // what could not go is put back in the box, also when it was tried while another page was on screen
  const back = hasReturned(s.id)
  // all that came back goes in the box at once, in the order it was written, ahead of what is typed there
  useEffect(() => { const l = takeReturned(s.id); if (l.length) giveBack({ text: l.map((r) => r.text.trim()).join('\n\n'), files: l.flatMap((r) => r.files) } as Sent, l.at(-1)!.why) }, [back])
  // a message waits while the agent works, so it can still be changed, unless it was sent now
  const next = sent.find((m) => m.state === 'waiting'), holds = working && listens
  const drop = (m: Sent) => setSent((l) => l.filter((x) => x !== m))
  const edit = (m: Sent) => { drop(m); setDraft((d) => (d.trim() ? `${m.text}\n${d}` : m.text)); setFiles((l) => [...l, ...(m.files ?? []).filter((a) => !l.some((x) => x.tag === a.tag))]); field.current?.focus() }

  const approving = s.engine && !ended ? engine.asks[0] ?? null : null
  const can = (!!draft.trim() || pictures > 0) && (!next || holds) && !busy && !lost && !now.question && !approving && !odd && (!ended || !!onWake)
  // as engines, Claude and Codex both take a message while they work, at their next step
  const stop = () => { if (s.engine) void bay.stop(s.id); else halt(s) }
  const post = (text: string, files: Attached[] = []) => { setWrong(''); if (!s.engine && modeWaits(s.agent, text, s.status)) setModeLater(true); setSent((l) => [...l.filter((m) => m.state !== 'command'), { text, at: Date.now(), state: 'waiting', files, ...(s.engine && { now: true }) }]); if (ended && !starting) { wakingUp(s.id); onWake!() } }
  // a message that starts with "!" is a command to run here, as in Claude Code's shell mode
  const shell = draft.startsWith('!'), command = shell ? draft.slice(1).trim() : '', runs = useRuns(s.id)
  const send = () => {
    if (shell) { if (command) { recall.current = null; runHere(s.id, s.cwd, command); setDraft(''); setAt(0) } return }
    if (can) { recall.current = null; post(withRuns(s.id, draft.trim()), stillIn(draft, files)); setDraft(''); setFiles([]); setAt(0) }
  }
  const goes = useRef<number | null>(null)
  const swap = (text: string, from: number, to: number) => {
    const end = from + text.length
    setDraft((d) => d.slice(0, from) + text + d.slice(to)); setAt(end)
    // what was typed while a note was made is behind it
    field.current?.focus(); goes.current = end + Math.max(0, (field.current?.selectionStart ?? to) - to)
  }
  // before the next key comes, or a letter typed right after lands behind everything
  useLayoutEffect(() => { const to = goes.current; if (to !== null) { goes.current = null; field.current?.setSelectionRange(to, to) } })
  const add = (l: string[]) => { if (l.length) put(`${l.map((f) => named(s.agent, f.replaceAll('\\', '/'))).join(' ')} `) }
  /** Files stand in the message as a tag each. */
  const attachAll = (paths: string[]) => {
    if (!paths.length) return
    let all = filesNow.current
    const tags = paths.map((p) => { const a = attach(p, all); all = [...all, a]; return a.tag })
    filesNow.current = all; setFiles(all); put(`${tags.join(' ')} `)
  }
  /** Words picked in an earlier answer stand in the message as [quote N]. */
  const quote = (text: string) => { if (quoteToIdea(s.id, text)) return; const q = attachQuote(text, filesNow.current); filesNow.current = [...filesNow.current, q]; setFiles(filesNow.current); put(`${q.tag} `) }
  // in the order they were given, however long each one takes to keep
  const line = useRef(Promise.resolve()), inLine = (paths: () => Promise<string[]>) => { line.current = line.current.then(paths).then((l) => attachAll(l), (e: Error) => setWrong(e.message)) }
  const keepAll = (l: File[]) => inLine(async () => { const at = await whereAre(l); return at.length === l.length ? at : Promise.all(l.map(keepOne)) })
  const addFiles = () => inLine(() => bay.pickFiles(s.cwd)), free = listens && !next && !busy && !lost
  const hints = useSuggest({
    s, draft, at: Math.min(at, draft.length), ready: free, mode: now.mode, model: used?.model ? modelName(used.model) : '', effort: used?.effort ?? undefined, others, put: swap,
    send: (c) => { if (free) post(c) },
    onMode: (m) => void turnMode(s, m).then((ok) => { if (!ok) setWrong(`${name} does not offer that mode in this session.`); field.current?.focus() }),
    onFiles: addFiles, onFolder: () => void bay.pickFolder(s.cwd).then((f) => { if (f) add([`${f}/`]) })
  })
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || hints.keys(e)) return
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyU') { e.preventDefault(); addFiles(); return }
    // what Claude suggests to say next is written out, to be changed or sent
    if ((e.key === 'Tab' || e.key === 'ArrowRight') && !draft && now.suggestion && !e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); setDraft(now.suggestion); setAt(now.suggestion.length); return }
    // a tag goes as a whole, with what it stands for
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.altKey && field.current!.selectionStart === field.current!.selectionEnd) {
      const c = cutTag(draft, field.current!.selectionStart, files, e.key === 'Backspace', e.ctrlKey)
      if (c) { e.preventDefault(); setDraft(c.text); setFiles(c.files); filesNow.current = c.files; setAt(c.at); goes.current = c.at; return }
    }
    // the arrows step over a tag as one thing
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey && !e.ctrlKey && !e.altKey && field.current!.selectionStart === field.current!.selectionEnd) {
      const to = overTag(draft, field.current!.selectionStart, files, e.key === 'ArrowLeft')
      if (to !== null) { e.preventDefault(); field.current!.setSelectionRange(to, to); setAt(to); goes.current = to; return }
    }
    // arrow up on the first line brings back what you sent before, newest first. Arrow down on the last line goes forward again, and past the newest to what you were typing
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.altKey && field.current!.selectionStart === field.current!.selectionEnd) {
      const list = [...past.current, ...sent.filter((m) => m.state !== 'command').map((m) => m.text.trim())].filter((t, i, l) => t && t !== l[i - 1]), c = field.current!.selectionStart
      if (e.key === 'ArrowUp' && rowOf(field.current!, c) === rowOf(field.current!, 0) && list.length) {
        const r = recall.current ?? { i: list.length, kept: draft }
        if (r.i > 0) { e.preventDefault(); r.i--; recall.current = r; setDraft(list[r.i]); setAt(0); goes.current = 0 }
        return
      }
      if (e.key === 'ArrowDown' && recall.current && rowOf(field.current!, c) === rowOf(field.current!, draft.length)) {
        e.preventDefault(); const r = recall.current; r.i++
        const t = r.i >= list.length ? r.kept : list[r.i]
        if (r.i >= list.length) recall.current = null
        setDraft(t); setAt(t.length); goes.current = t.length
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); send() }
    else if (e.key === 'Escape' && working && listens) { e.preventDefault(); stop() }
  }
  const paste = (e: ClipboardEvent) => {
    const got = [...e.clipboardData.files]
    if (!got.length || e.clipboardData.getData('text')) return
    e.preventDefault()
    // files copied in Explorer are where they are. A picture from the screen has to be kept somewhere first
    inLine(async () => { const l = await bay.copiedFiles().catch(() => []), same = l.length === got.length && got.every((f) => l.some((p) => p.split(/[\\/]/).pop() === f.name)); return same ? l : Promise.all(got.map(keepOne)) })
  }
  // the chat has it by now, in the words that were sent or joined with others
  // what you sent in this chat, oldest first, for arrow up and down in the message box
  const past = useRef<string[]>([]), recall = useRef<{ i: number; kept: string } | null>(null)
  const settle = (said: Said[]) => setSent((l) => {
    past.current = said.filter((x) => x.who === 'you' && x.text.trim()).map((x) => x.text.replace(/\s*\[Image #\d+\]\s*/g, ' ').trim()).filter(Boolean)
    const yours = said.filter((x) => x.who === 'you'), ran = said.filter((x) => x.who === 'cmd')
    // the chat keeps each picture as a line of yours with no words, the message itself or right after it
    const picturesOf = (y: Said) => { let n = 0; for (let i = said.indexOf(y); i >= 0 && i < said.length && (said[i] === y || (said[i].who === 'you' && said[i].picture && !said[i].text.trim())); i++) if (said[i].picture) n++; return n }
    // a command the chat has written down with what it printed shows from there
    const left = l.filter((m) => !(m.state === 'command' && ran.some((c) => c.at >= m.at - 10_000 && c.text.split(/\s/)[0] === m.text.split(/\s/)[0]))).filter((m) => m.state !== 'sent' || !yours.some((y) => {
      const w = wordsOf(m.text), pics = (m.files ?? []).filter((f) => f.picture && m.text.includes(f.tag)).length
      // a message with no words, only pictures, is known by how many pictures it has. Its time in the chat can be a moment before shellBay's
      return y.at >= m.at - 10_000 && ((w.length ? w.every((x) => whole(y.text).includes(plain(x))) : pics ? picturesOf(y) === pics : y.at >= m.at) || (!working && y.at >= m.at))
    }))
    return left.length === l.length ? l : left
  })
  // files dropped anywhere on the chat
  const [dropping, setDropping] = useState(false), keepNow = useRef(keepAll), attachNow = useRef(attachAll); keepNow.current = keepAll; attachNow.current = attachAll
  useEffect(() => {
    const files = (e: DragEvent) => !!(e.dataTransfer?.types.includes('Files') || e.dataTransfer?.types.includes(FILE)) && !!field.current?.offsetParent && !field.current.disabled
    const over = (e: DragEvent) => { if (!files(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; setDropping(true) }
    const left = (e: DragEvent) => { if (!e.relatedTarget) setDropping(false) }
    const drop = (e: DragEvent) => { setDropping(false); if (!files(e)) return; e.preventDefault(); const ours = e.dataTransfer!.getData(FILE); if (ours) attachNow.current([ours]); else { keepNow.current([...e.dataTransfer!.files]); bay.window('front') } field.current?.focus() }
    addEventListener('dragover', over); addEventListener('dragleave', left); addEventListener('drop', drop)
    return () => { removeEventListener('dragover', over); removeEventListener('dragleave', left); removeEventListener('drop', drop) }
  }, [])
  const hint = dropping ? 'Drop to add it to your message' : lost ? 'Connecting to your sessions again' : now.question || approving ? 'Answer the question above first' : ended ? (onWake ? 'Send a message to continue this chat' : 'This session has ended') : now.suggestion && listens && !working ? `${now.suggestion}   (Tab to use it)` : `Message ${name}, or type / for commands and @ for files`
  // a copy has nothing of its own until something is said in it
  const copied = s.started ? undefined : /--resume ([0-9a-f-]{36}) --fork-session$/.exec(s.command)?.[1]
  const limits = useLimits(s, used, now.plan)
  return (
    <>
    <Reading pinPlan={working} agent={s.agent} chatId={copied ?? s.chatId!} title={s.title} live={!ended} soon={working || sent.some((m) => m.state === 'sent')} fresh={!s.started && !copied} look={`${s.status} ${sent.length}`} jump={sent.length ? sent.at(-1)!.at : 0} bare onSaid={(l) => { settle(l); setSaidLast(l.findLast((x) => x.who === 'agent')?.text ?? ''); setTold((was) => { const t = lastTold(was[0] ?? null, l); return t === (was[0] ?? null) ? was : t ? [t] : [] }) }} onSide={onSide} onFork={onFork} onOffer={onOffer} onQuote={ended && !onWake ? undefined : quote} onUndo={(file, change) => bay.undoChange(s.id, file, change).then(() => null, (e: Error) => { onError(e.message); return e.message })} onRewind={onRewind} onFile={(f) => bay.openFile(s.id, f)}
      tail={(plan) => <>
        {sent.map((m) => m.state === 'command' ? now.question || (odd && now.page) ? null : m.printed ? <div key={m.at} className="went">{m.text}<pre>{m.printed}</pre></div> : <p key={m.at} className="went">Sent {m.text.split(/\s/)[0]}.{!s.engine && <> What it answers is in the <button className="link" onClick={onTerminal}>terminal</button>.</>}</p> : <article key={m.at} className="you">{(() => { const pics = (m.files ?? []).filter((f) => f.picture && m.text.includes(f.tag)); return pics.length ? <div className="sent-pictures">{pics.map((f) => <Picture key={f.tag} file={f.path} onFile={(x) => bay.openFile(s.id, x)} />)}</div> : null })()}{shellParts(m.text).flatMap((x, i) => ('command' in x ? [<ShellRun key={i} command={x.command} out={x.out} />] : []))}<div className="asis">{shellWords(m.text) ? tagged(shellWords(m.text), m.files ?? []).map((p, i) => 'text' in p ? p.text.replace(/^\n|\n$/g, '') : p.file.quote !== undefined ? <b key={i} className="tag quote" title={p.file.quote}>{p.file.tag}</b> : p.file.picture ? <span key={i} className="tag picture-tag">Image {(m.files ?? []).filter((f) => f.picture && m.text.includes(f.tag)).indexOf(p.file) + 1}</span> : <button key={i} className="link tag" title={`Open ${p.file.path.split(/[\\/]/).pop()}`} onClick={() => bay.openFile(s.id, p.file.path)}>{p.file.tag}</button>) : 'A picture'}</div>{m.files?.filter((f) => f.quote !== undefined).map((f) => <blockquote key={f.tag} className="quoted"><b>{f.tag}</b><span>{f.quote}</span></blockquote>)}{m.files?.some((f) => f.picture && !m.text.includes(f.tag)) && <div className="sent-pictures">{m.files.filter((f) => f.picture && !m.text.includes(f.tag)).map((f) => <Picture key={f.path} file={f.path} onFile={(x) => bay.openFile(s.id, x)} />)}</div>}{m.queued && m.state === 'sent' && <footer className="stays">{s.engine ? `Sent. ${name} reads it at its next step.` : `In line. ${name} reads it when this step is done`}</footer>}{m.state === 'waiting' && (busy && m === sent.find((x) => x.state === 'waiting') ? <footer className="stays going">Sending</footer> : holds && !m.now ? <footer className="stays held">Goes by itself when {name} is done working.<span className="acts">{!s.engine && <button className="link" title={`Send it now. ${name} reads it when its current step is done`} onClick={() => setSent((l) => l.map((x) => (x === m ? { ...x, now: true } : x)))}>Send now</button>}<button className="icon-act" aria-label="Edit" title="Edit: put it back in the message box to change it" onClick={() => edit(m)}>{PENCIL}</button><button className="icon-act" aria-label="Remove" title="Remove: do not send it" onClick={() => drop(m)}>{BIN}</button></span></footer> : <footer className="stays"><i className="spin" />{ended || starting || !listens ? `Goes out when ${name} is ready` : 'Sending'}</footer>)}</article>)}
        {runs.map((r) => <ShellRun key={r.key} command={r.command} out={r.out} onStop={() => stopRun(r)} />)}
        {s.failed && (s.status === 'needs-you' || (s.engine && (s.status === 'done' || s.status === 'idle' || s.status === 'ended'))) && !working && !now.question && <p className="failed" role="alert"><b>{name} stopped because of an error</b>{s.note}</p>}
        {plan}
        {(working || s.engine) && now.draft && (s.engine ? stillLive(now.draft, saidLast) : !whole(saidLast).startsWith(whole(now.draft).slice(0, 60))) && <article className="agent draft" aria-label="What it is writing"><p>{now.draft}</p></article>}
        {approving?.tool === 'AskUserQuestion' ? <Questions key={approving.ask} card={approving} name={name} onAnswer={(answers) => void bay.answer(s.id, approving.ask, answers ? 'once' : 'deny', answers ?? undefined).catch((e: Error) => onError(e.message))} />
        : s.browserAsk ? <BrowserAsk key={s.browserAsk.id} ask={s.browserAsk} name={name} /> : approving ? <Approval key={approving.ask} card={approving} name={name} onAnswer={(allow) => void bay.answer(s.id, approving.ask, allow).catch((e: Error) => onError(e.message))} /> : now.question ? <Asks key={now.question.key} s={s} q={now.question} onTerminal={onTerminal} /> : odd && now.page ? <AgentPage session={s} text={now.page} onTerminal={onTerminal} /> : odd ? <section className="asks-you"><p>{name} shows something that only works in the terminal.</p><button onClick={onTerminal}>Open the terminal</button></section> : working ? <><Working from={workingSince(told, s.movedAt, began.current)} helping={helping} doing={now.doing} />{s.engine && <TurnSteps steps={engine.steps} />}</> : helping && helping.working > 0 && <p className="at-work" role="status">Its own turn is done. <Helpers h={helping} /></p>}
      </>}
      foot={<div className={`composer ${dropping ? 'dropping' : ''} ${shell ? 'shell' : ''}`}>
        {hints.list && <Suggestions list={hints.list} mark={Math.min(hints.mark, Math.max(0, hints.list.length - 1))} wait={hints.wait} onMark={hints.setMark} onTake={(p) => { hints.take(p); field.current?.focus() }} onAway={hints.shut} />}
        {modeLater && !wrong && <p className="later" role="status">{name} keeps the permissions this task began with. The new ones start with your next message.</p>}
        {wrong && <p role="alert">{wrong} {now.box && !onlyPictures(now.box) ? <button className="link" title={`Empty ${name}'s box`} onClick={() => { bay.write(s.id, '\x15'.repeat(now.box!.split('\n').length)); setWrong(''); field.current?.focus() }}>Clear it</button> : <button className="link" onClick={onTerminal}>Open the terminal</button>}</p>}
        <div onClick={(e) => { if (e.target === e.currentTarget) field.current?.focus() }}>
          {pictures > 0 && <em>{pictures === 1 ? '1 picture' : `${pictures} pictures`} added<button className="link" title={`Take ${pictures === 1 ? 'it' : 'them'} out of ${name}'s box`} onClick={() => { bay.write(s.id, '\x15'); field.current?.focus() }}>Remove</button></em>}
          <button className="icon" aria-label="Add" title="Add files, commands and more" aria-expanded={!!hints.menu} onMouseDown={(e) => e.preventDefault()} onClick={() => { hints.open(hints.menu ? null : 'add'); field.current?.focus() }}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 3v10M3 8h10" /></svg></button>
          <div className="typed">
          <div className="marks" ref={marks} aria-hidden>{tagged(draft, files).map((x, i) => 'text' in x ? x.text : <mark key={i}><i>[</i>{x.file.tag.slice(1, -1)}<i>]</i></mark>)}{!draft || draft.endsWith('\n') ? '\u200b' : '' /* an empty last line has a height. After a space at the end of a full line it would add one */}</div>
          <textarea ref={field} onFocus={() => typedIn(s.id, null)} onScroll={(e) => { if (marks.current) marks.current.scrollTop = e.currentTarget.scrollTop }} rows={1} value={draft} placeholder={hint} aria-label={`Message ${name}`} disabled={ended && !onWake} aria-autocomplete="list" aria-controls={hints.list ? 'suggest' : undefined} aria-activedescendant={hints.list?.length ? `suggest-${hints.mark}` : undefined} onSelect={(e) => setAt(e.currentTarget.selectionStart)} onChange={(e) => { recall.current = null; setDraft(e.target.value); setAt(e.target.selectionStart); setWrong(''); if (hints.menu) hints.open(null) }} onKeyDown={keys} onPaste={paste} />
          </div>
          {working && !draft.trim() && listens ? <button className="icon go" aria-label="Stop" title="Stop what it is doing (Esc)" onClick={stop}><svg viewBox="0 0 16 16" aria-hidden><rect x="4.500" y="4.500" width="7" height="7" rx="1.500" /></svg></button>
            : <button className="icon go" aria-label="Send" title={shell ? 'Run (Enter)' : 'Send (Enter)'} disabled={shell ? !command : !can} onClick={send}><svg viewBox="0 0 16 16" aria-hidden><path d="M8 13V3.500M4 7.500l4-4 4 4" /></svg></button>}
        </div>
        {shell && <p className="shell-hint">! for shell mode</p>}
        <footer>
          <button title={s.remote ? s.cwd : `Switch project - ${s.cwd}`} disabled={!!s.remote} onClick={() => setSwitching(true)}><svg viewBox="0 0 16 16" aria-hidden><path d="M2 4.500a1 1 0 0 1 1-1h3l1.500 1.500H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" /></svg>{last(s.cwd)}</button>
          {branch && <button title={onReview ? 'See what changed in this project' : 'Branch'} disabled={!onReview} onClick={onReview}><svg viewBox="0 0 16 16" aria-hidden><circle cx="4.500" cy="3.500" r="1.500" /><circle cx="4.500" cy="12.500" r="1.500" /><circle cx="11.500" cy="5" r="1.500" /><path d="M4.500 5v6M11.500 6.500c0 3-7 2-7 4.500" /></svg>{branch}</button>}
          <i />
          {s.engine ? <EngineMenus s={s} engine={engine} disabled={ended} modelName={modelName} /> : <>
          {used?.model && <button title="Change the model" disabled={!free} onClick={() => post('/model')}>{modelName(used.model)}</button>}
          {s.agent === 'claude' && now.mode && MODES[now.mode] && <button title="Change the permission mode" disabled={!free} onMouseDown={(e) => e.preventDefault()} onClick={() => { hints.open(hints.menu === 'modes' ? null : 'modes'); field.current?.focus() }}>{MODES[now.mode][0]}</button>}
          {s.agent === 'codex' && <button title="Change what Codex may do without asking. Its choices show here" disabled={!free} onClick={() => post('/permissions')}>Permissions</button>}
          {used?.effort && (s.agent === 'claude' || s.agent === 'codex') && <button title={s.agent === 'claude' ? 'Change how hard Claude thinks' : 'Change the model and how hard it thinks'} disabled={!free} onMouseDown={(e) => e.preventDefault()} onClick={() => { if (s.agent === 'claude') { hints.open(hints.menu === 'effort' ? null : 'effort'); field.current?.focus() } else post('/model') }}>{EFFORTS[used.effort]?.[0] ?? `${used.effort} effort`}</button>}
          </>}
          <Context s={s} used={used} who={name} onAll={onUsage} onMore={s.engine || !free ? undefined : () => post('/context')} />
          <Limits limits={limits} who={name} onAll={onUsage} />
        </footer>
      </div>} />
    {switching && <SwitchProject id={s.id} folder={s.cwd} known={known} onClose={() => setSwitching(false)} />}
    </>
  )
}
