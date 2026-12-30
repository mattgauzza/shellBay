// Sends a message through the agent's own terminal, the way a person would type it.
import type { Terminal as Xterm } from '@xterm/xterm'
import { useEffect, useState } from 'react'
import type { Session } from '../shared/types.ts'
import { boxOf, modeOf, pageOf, printedAfter, questionOf, shellMode, suggestionOf, type Question, type Screen, doingOf, draftOf, planOf, type Doing } from './agentScreen.ts'
import { shown } from './Terminal.tsx'
import { partsOf, type Attached } from './attach.ts'
import { named } from './suggest.ts'

const LOOK_MS = 200, SETTLE_MS = 3000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(ok: () => boolean, ms: number) { for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (ok()) return true; return ok() }

function read(term: Xterm): Screen {
  const b = term.buffer.active, rows = []
  for (let y = 0; y < term.rows; y++) {
    const line = b.getLine(b.baseY + y)
    let text = '', bright = ''
    for (let x = 0; line && x < term.cols; x++) {
      const c = line.getCell(x)!, t = c.getWidth() ? c.getChars() || ' ' : ''
      text += t; bright += c.isDim() ? ' '.repeat(t.length) : t
    }
    rows.push({ text: text.trimEnd(), bright: bright.trimEnd() })
  }
  return { rows, x: b.cursorX, y: b.cursorY, cols: term.cols }
}
const termOf = (id: string) => (shown?.session.id === id ? shown.term : null)
/** The screens of sessions this window does not show, as the keeper has them. Kept fresh only while something waits for them. */
const far = new Map<string, Screen>()
/** Asks the keeper what a session's screen shows now. */
export async function lookFar(id: string) { const r = await bay.ask('screen', { id }).catch(() => null) as Screen | null; if (r?.rows) far.set(id, r); else far.delete(id) }
export const forgetFar = (id: string) => far.delete(id)
/** What a session's screen shows: its terminal here, or what the keeper said last. */
const screenOf = (id: string): Screen | null => { const t = termOf(id); return t ? read(t) : far.get(id) ?? null }
/** Text pasted the way a terminal pastes it: lines end in Enter, and the agent is told it was pasted. */
const pasteFar = (id: string, text: string) => bay.write(id, `\x1b[200~${text.replace(/\r?\n/g, '\r')}\x1b[201~`)

export type Look = { /** What is in the agent's box. Null when it takes no message now. */ box: string | null; question: Question | null; /** There is something on its screen. */ any: boolean; /** How Claude asks before it acts, as it names it. */ mode: string | null; /** What else it shows, such as its settings. */ page: string | null; /** What Claude suggests to say next. */ suggestion: string | null; /** What it is doing right now. */ doing: Doing | null; /** The words it is writing now. */ draft: string | null; /** Copilot's plan, as its screen says it. */ plan: { used: number; count: string } | null }
const NOTHING: Look = { box: null, question: null, any: false, mode: null, page: null, suggestion: null, doing: null, draft: null, plan: null }
export function look(s: Session): Look {
  const at = screenOf(s.id)
  if (!at) return NOTHING
  const box = boxOf(s.agent, at), question = questionOf(s.agent, at)
  return { box, question, any: at.rows.some((r) => r.text.trim()), mode: s.agent === 'claude' && box !== null ? modeOf(at) : null, page: box === null && !question ? pageOf(at) : null, suggestion: suggestionOf(s.agent, at), doing: doingOf(s.agent, at), draft: draftOf(s.agent, at), plan: planOf(s.agent, at) }
}

/** What the agent's screen shows now, looked at a few times a second and only when it drew something. */
export function useScreen(s: Session, off: boolean): Look {
  const [now, setNow] = useState(NOTHING)
  useEffect(() => {
    setNow(NOTHING)
    if (off) return
    let drew = true, term: Xterm | null = null, stop = () => {}
    const timer = setInterval(() => {
      const t = termOf(s.id)
      if (t !== term) { stop(); term = t; drew = true; const on = t?.onWriteParsed(() => { drew = true }); stop = () => on?.dispose() }
      if (!drew) return
      drew = false
      const next = look(s)
      setNow((was) => (was.box === next.box && was.any === next.any && was.mode === next.mode && was.page === next.page && was.suggestion === next.suggestion && JSON.stringify(was.doing) === JSON.stringify(next.doing) && was.draft === next.draft && JSON.stringify(was.plan) === JSON.stringify(next.plan) && was.question?.key === next.question?.key && was.question?.at === next.question?.at ? was : next))
    }, LOOK_MS)
    return () => { clearInterval(timer); stop() }
  }, [s.id, off])
  return now
}

/** Pictures an agent took from the clipboard stand in its box as [Image #1]. They belong to the message. */
/** How many pictures stand in an agent's box. */
export const picturesIn = (box: string) => (box.match(/\[image[^\]\n]*\]/gi) ?? []).length
export const onlyPictures = (box: string) => /^(\[[^\]\n]*\]\s*)*$/.test(box)
export type Refused = 'asks' | 'typed' | 'stuck'
/** In line behind what the agent does now. */
export type Queued = 'queued'

/** A box gone longer than this is gone for a page or a question. One that comes back sooner was being drawn. */
const BLINK_MS = 600
/** Sends a message. Nothing is pressed unless the agent's box is there, and Enter only follows once the text is in it. */
export async function say(s: Session, text: string, files: Attached[] = [], ours: string[] = []): Promise<Refused | Queued | null> {
  // a session that is not on screen is read from the keeper while this goes on
  const shownHere = !!termOf(s.id)
  let sending = true
  if (!shownHere) { await lookFar(s.id); void (async () => { while (sending) { await sleep(80); await lookFar(s.id) } })() }
  try { return await sayTo(s, text, files, ours) } finally { sending = false }
}
const flat = (t: string) => t.replace(/\s+/g, '')
async function sayTo(s: Session, text: string, files: Attached[], ours: string[]): Promise<Refused | Queued | null> {
  await until(() => look(s).box !== null, BLINK_MS)
  const before = look(s).box
  if (before === null) return 'asks'
  const term = () => termOf(s.id)
  // after Escape, Claude puts a message it had not answered back in its box. It is one shellBay sent, so it goes with this one
  const back = !onlyPictures(before) && ours.some((t) => flat(t) === flat(before))
  if (back) text = `\n\n${text}`
  else if (!onlyPictures(before)) return 'typed'
  // a message would be run as a command. Backspace in the empty box leaves that mode
  if (!back && !text.trimStart().startsWith('!') && shellMode(s.agent, screenOf(s.id)!)) {
    if (before !== '') return 'typed'
    bay.write(s.id, '\x7f')
    if (!(await until(() => { const at = screenOf(s.id); return !!at && !shellMode(s.agent, at) }, SETTLE_MS))) return 'stuck'
  }
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
  // Claude and Codex take a picture whose path is pasted on its own
  const parts = partsOf(clean, files, (p) => named(s.agent, p.replaceAll('\\', '/')), s.agent === 'claude' || s.agent === 'codex')
  for (const [n, p] of parts.entries()) {
    const was = n ? look(s).box : before
    // with a space after it, Enter does not choose another file from the agent's own list
    // a picture is marked as pasted even when the agent did not ask for that, because only then is it taken as one
    if ('picture' in p) bay.write(s.id, `\x1b[200~${p.picture}\x1b[201~`)
    else { const t = n === parts.length - 1 && /(^|\s)[@$]\S+$/.test(p.text) ? `${p.text} ` : p.text, here = term(); if (here) here.paste(t); else pasteFar(s.id, t) }
    // a picture is read before it stands as one. What is pasted before that joins its path, and then neither is a picture
    const had = picturesIn(was ?? '')
    if ('picture' in p) { if (!(await until(() => picturesIn(look(s).box ?? '') > had, SETTLE_MS * 2))) return 'stuck' }
    else if (!(await until(() => { const b = look(s).box; return b === null || b !== was }, SETTLE_MS))) return 'stuck'
    await sleep(120) // a long text is drawn in more than one piece
  }
  const words = parts.map((p) => ('text' in p ? p.text : '')).join('')
  // while the agent draws, its box can be gone for a moment, and that is not a question
  await until(() => look(s).box !== null, BLINK_MS)
  const full = look(s).box
  if (full === null) return 'asks'
  // it went when the box can be read again and the words are not in it. While the agent draws, the box can be gone for a moment
  const squash = (t: string) => t.replace(/\s+/g, ''), tail = squash(words).slice(-24)
  // a box that stays away is gone for a page or a question. One that only blinks is being drawn
  let away = 0
  const went = () => { const b = look(s).box; if (b !== null) { away = 0; return tail ? !squash(b).includes(tail) : b !== full } away ||= Date.now(); return Date.now() - away > BLINK_MS }
  const settled = async () => { away = 0; await until(went, SETTLE_MS); await sleep(250); return went() }
  // Enter can be taken for choosing a command from a list, and then it is needed once more
  for (let n = 0; n < 2; n++) {
    bay.write(s.id, '\r')
    // Codex takes it in after the step it is on, and says so
    if (await settled()) return s.agent === 'codex' && /submitted after next tool call/i.test(screenText(s)) ? 'queued' : null
    // Codex takes no message while it waits for some commands, and says Tab puts it in line
    if (s.agent === 'codex' && /tab to queue message/i.test(screenText(s))) { bay.write(s.id, '\t'); if (await settled()) return 'queued' }
  }
  return 'stuck'
}
/** Everything on the agent's screen. */
const screenText = (s: Session) => screenOf(s.id)?.rows.map((r) => r.text).join('\n') ?? ''

/** Picks an answer by moving the mark to it, and presses Enter only when it is there and the question is still the same. */
export async function answer(s: Session, q: Question, to: number): Promise<boolean> {
  for (let n = 0; n <= q.choices.length; n++) {
    // a question can be read while it is being drawn again. It is the same one once it is drawn
    await until(() => look(s).question?.key === q.key, 600)
    const now = look(s).question
    if (now?.key !== q.key) return false
    if (now.at === to) { bay.write(s.id, '\r'); await until(() => look(s).question?.key !== q.key, SETTLE_MS); return true }
    bay.write(s.id, now.at < to ? '\x1b[B' : '\x1b[A')
    if (!(await until(() => { const l = look(s).question; return l?.key !== q.key || l.at !== now.at }, SETTLE_MS))) return false
  }
  return false
}
/** Moves the mark to a choice without picking it. False when the question changed on the way. */
async function markTo(s: Session, q: Question, to: number): Promise<boolean> {
  for (let n = 0; n <= q.choices.length + 1; n++) {
    await until(() => asked(look(s).question) === asked(q), 600)
    const now = look(s).question
    if (!now || asked(now) !== asked(q)) return false
    if (now.at === to) return true
    bay.write(s.id, now.at < to ? '\x1b[B' : '\x1b[A')
    if (!(await until(() => { const l = look(s).question; return !l || l.at !== now.at }, SETTLE_MS))) return false
  }
  return false
}
const asked = (q: Question | null) => q ? q.about.join('\n') : ''
/** Types an answer into a choice that takes words, such as "Type something else", and gives it. */
export async function answerText(s: Session, q: Question, to: number, text: string): Promise<boolean> {
  if (!(await markTo(s, q, to))) return false
  bay.write(s.id, text.replace(/[\x00-\x1f\x7f]/g, ' '))
  await until(() => look(s).question?.choices[to]?.label.includes(text.slice(-12)) ?? false, SETTLE_MS)
  bay.write(s.id, '\r')
  return until(() => asked(look(s).question) !== asked(q), SETTLE_MS)
}
/** A choice that can be ticked, and whether it is. */
export const ticked = (label: string) => /^\[[x✓√✔]\]/i.test(label)
/** Ticks the choices wanted and no others, then goes on to the next question, the way → does. */
export async function answerMany(s: Session, q: Question, wanted: number[]): Promise<boolean> {
  for (let i = 0; i < q.choices.length; i++) {
    await until(() => asked(look(s).question) === asked(q), 600)
    const now = look(s).question
    if (!now || asked(now) !== asked(q)) return false
    if (ticked(now.choices[i]?.label ?? '') === wanted.includes(i)) continue
    if (!(await markTo(s, now, i))) return false
    bay.write(s.id, ' ')
    if (!(await until(() => ticked(look(s).question?.choices[i]?.label ?? '') === wanted.includes(i), SETTLE_MS))) return false
  }
  bay.write(s.id, '\x1b[C')
  return until(() => asked(look(s).question) !== asked(q), SETTLE_MS)
}
/** Turns to another of Claude's modes, the way Shift+Tab does. False when it is not among them. */
export async function turnMode(s: Session, to: string): Promise<boolean> {
  // while it draws, its line can be gone for a moment
  await until(() => !!look(s).mode, SETTLE_MS)
  const first = look(s).mode
  for (let n = 0; n < 7; n++) {
    const now = look(s).mode
    if (now === to) return true
    if (!now || (n && now === first)) return false
    bay.write(s.id, '\x1b[Z')
    if (!(await until(() => { const m = look(s).mode; return !!m && m !== now }, SETTLE_MS))) return false
  }
  return false
}
/** What a command printed, when it is the last thing in the terminal. */
export function printedBy(s: Session, command: string): string {
  const term = termOf(s.id), b = term?.buffer.active
  if (!term || !b || look(s).box === null) return ''
  const lines = []
  for (let y = Math.max(0, b.baseY + term.rows - 600); y < b.baseY + term.rows; y++) lines.push(b.getLine(y)?.translateToString(true) ?? '')
  return printedAfter(lines, command)
}
/** Stops what the agent does now. */
const halted = new Map<string, number>()
/** Pressed once: another press right after could end Copilot, for which a second Ctrl+C means quit. */
export const halt = (s: Session) => { if (Date.now() - (halted.get(s.id) ?? 0) < 2000) return; halted.set(s.id, Date.now()); bay.write(s.id, s.agent === 'copilot' ? '\x03' : '\x1b') }
/** Lets the agent take a picture from the clipboard. */
export const takePicture = (s: Session) => bay.write(s.id, s.agent === 'claude' ? '\x1bv' : '\x16')
