// Sends a message through the agent's own terminal, the way a person would type it.
import type { Terminal as Xterm } from '@xterm/xterm'
import { useEffect, useState } from 'react'
import type { Session } from '../shared/types.ts'
import { boxOf, modeOf, pageOf, printedAfter, questionOf, type Question, type Screen } from './agentScreen.ts'
import { shown } from './Terminal.tsx'

const LOOK_MS = 200, SETTLE_MS = 1500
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

export type Look = { /** What is in the agent's box. Null when it takes no message now. */ box: string | null; question: Question | null; /** There is something on its screen. */ any: boolean; /** How Claude asks before it acts, as it names it. */ mode: string | null; /** What else it shows, such as its settings. */ page: string | null }
const NOTHING: Look = { box: null, question: null, any: false, mode: null, page: null }
function look(s: Session): Look {
  const term = termOf(s.id)
  if (!term) return NOTHING
  const at = read(term)
  const box = boxOf(s.agent, at), question = questionOf(s.agent, at)
  return { box, question, any: at.rows.some((r) => r.text.trim()), mode: s.agent === 'claude' && box !== null ? modeOf(at) : null, page: box === null && !question ? pageOf(at) : null }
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
      setNow((was) => (was.box === next.box && was.any === next.any && was.mode === next.mode && was.page === next.page && was.question?.key === next.question?.key && was.question?.at === next.question?.at ? was : next))
    }, LOOK_MS)
    return () => { clearInterval(timer); stop() }
  }, [s.id, off])
  return now
}

/** Pictures an agent took from the clipboard stand in its box as [Image #1]. They belong to the message. */
export const onlyPictures = (box: string) => /^(\[[^\]\n]*\]\s*)*$/.test(box)
export type Refused = 'asks' | 'typed' | 'stuck'

/** Sends a message. Nothing is pressed unless the agent's box is there, and Enter only follows once the text is in it. */
export async function say(s: Session, text: string): Promise<Refused | null> {
  const term = termOf(s.id), before = look(s).box
  if (!term || before === null) return 'asks'
  if (!onlyPictures(before)) return 'typed'
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
  if (clean) {
    // with a space after it, Enter does not choose another file from the agent's own list
    term.paste(/(^|\s)[@$]\S+$/.test(clean) ? `${clean} ` : clean)
    if (!(await until(() => { const b = look(s).box; return b === null || b !== before }, SETTLE_MS))) return 'stuck'
    await sleep(120) // a long text is drawn in more than one piece
  }
  const full = look(s).box
  if (full === null) return 'asks'
  // Enter can be taken for choosing a command from a list, and then it is needed once more
  for (let n = 0; n < 2; n++) {
    bay.write(s.id, '\r')
    if (await until(() => look(s).box !== full, SETTLE_MS)) return null
  }
  return 'stuck'
}

/** Picks an answer by moving the mark to it, and presses Enter only when it is there and the question is still the same. */
export async function answer(s: Session, q: Question, to: number): Promise<boolean> {
  for (let n = 0; n <= q.choices.length; n++) {
    const now = look(s).question
    if (now?.key !== q.key) return false
    if (now.at === to) { bay.write(s.id, '\r'); await until(() => look(s).question?.key !== q.key, SETTLE_MS); return true }
    bay.write(s.id, now.at < to ? '\x1b[B' : '\x1b[A')
    if (!(await until(() => { const l = look(s).question; return l?.key !== q.key || l.at !== now.at }, SETTLE_MS))) return false
  }
  return false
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
export const halt = (s: Session) => bay.write(s.id, s.agent === 'copilot' ? '\x03' : '\x1b')
/** Lets the agent take a picture from the clipboard. */
export const takePicture = (s: Session) => bay.write(s.id, s.agent === 'claude' ? '\x1bv' : '\x16')
