// What an agent shows in its terminal, so the chat page knows whether it takes a message or asks something.
// When nothing here recognizes the screen, nothing is sent: a message that lands on a permission question would answer it.
import type { Session } from '../shared/types.ts'

export type Row = { text: string; /** The same without what is drawn dim, such as a hint in an empty box. Dim letters are spaces. */ bright: string }
export type Screen = { rows: Row[]; x: number; y: number; cols: number }
export type Choice = { number: string; label: string; more: string }
export type Question = { about: string[]; choices: Choice[]; /** Which one is marked. */ at: number; /** More than one can be picked, which is left to the terminal. */ many: boolean; key: string }

// Claude's box begins with ! in its shell mode
const RULE = /^─{10}/, MARK = /^[>❯›!]([\s⠀-⣿]|$)/, MOST_ABOUT = 16
const KEYS = /\b(enter|esc)\b.{0,12}\b(confirm|select|cancel|back|submit)\b/i

/** What is typed in the agent's box and not sent. Null when the box is not there or does not listen. */
export function boxOf(agent: Session['agent'], s: Screen): string | null {
  const { rows, x, y, cols } = s, text = (n: number) => rows[n]?.text ?? ''
  if (x < 2 || x >= cols || y >= rows.length) return null
  let top = y
  const inside = (from: number, to: number, skip: number) => rows.slice(from, to).map((r) => r.bright.slice(skip).replace(/[⠀-⣿]/g, ' ').trimEnd()) /* Codex draws moving dots behind its box */.join('\n').trim()
  if (agent === 'copilot') {
    while (top >= 0 && text(top).startsWith('┃')) top--
    let end = y
    while (text(end).startsWith('┃')) end++
    return top < y && text(top).startsWith('╻') && text(end).startsWith('╹') ? inside(top + 1, end, 2) : null
  }
  while (top >= 0 && !MARK.test(text(top))) { if (RULE.test(text(top))) return null; top-- }
  if (top < 0) return null
  if (agent === 'claude') {
    const end = rows.findIndex((r, n) => n > y && RULE.test(r.text))
    return RULE.test(text(top - 1)) && end > 0 ? inside(top, end, 2) : null
  }
  if (agent !== 'codex' || !text(top).startsWith('›') || rows.slice(top).some((r) => KEYS.test(r.text))) return null
  let end = y + 1
  while (end < rows.length && text(end).replace(/[⠀-⣿]/g, '').trim()) end++
  return inside(top, end, 2)
}

/** What Claude suggests to say next, drawn dim in its empty box. Its usual hint, Try "…", is not a suggestion. */
export function suggestionOf(agent: Session['agent'], s: Screen): string | null {
  if (agent !== 'claude' || boxOf(agent, s) !== '') return null
  let top = s.y
  while (top >= 0 && !MARK.test(s.rows[top]?.text ?? '')) top--
  const end = s.rows.findIndex((r, n) => n > top && RULE.test(r.text))
  const said = s.rows.slice(top, end).map((r) => r.text.slice(2).trim()).join(' ').trim()
  return said && !/^Try "/.test(said) ? said : null
}

/** Claude takes what is typed as a command to run, after a ! was typed in its empty box. */
export function shellMode(agent: Session['agent'], s: Screen): boolean {
  if (agent !== 'claude' || boxOf(agent, s) === null) return false
  let top = s.y
  while (top >= 0 && !MARK.test(s.rows[top]?.text ?? '')) top--
  return (s.rows[top]?.text ?? '').startsWith('!')
}

const bare = (t: string) => t.replace(/^[│┃] ?/, '').replace(/\s*[│┃]\s*$/, '').trimEnd()
/** A numbered list to choose from, with what it is about. */
export function questionOf(agent: Session['agent'], s: Screen): Question | null {
  if (boxOf(agent, s) !== null) return null
  const lines = s.rows.map((r) => bare(r.text)), one = (n: number) => /^(\s*)([>❯›]?)(\s*)(\d+)\.\s+(\S.*)$/.exec(lines[n] ?? '')
  let mark = -1
  for (let n = lines.length - 1; n >= 0 && mark < 0; n--) if (one(n)?.[2]) mark = n
  // a message that begins with a number looks the same, but nothing under it says which keys to press
  if (mark < 0 || !s.rows.slice(mark).some((r) => KEYS.test(r.text))) return null
  let first = mark, last = mark
  while (first > 0 && lines[first - 1].trim() && !RULE.test(lines[first - 1])) first--
  while (first < mark && !one(first)) first++
  while (last + 1 < lines.length && lines[last + 1].trim() && !KEYS.test(lines[last + 1])) last++
  const choices: Choice[] = []
  let at = 0
  for (let n = first; n <= last; n++) {
    const o = one(n), was = choices.at(-1)
    if (o) { if (o[2]) at = choices.length; choices.push({ number: o[4], label: o[5].replace(/\s+[↓↑]\s*$/, '').trim(), more: '' }) }
    // a label that filled its line goes on in the next one. Otherwise the next line explains it.
    else if (was && !was.more && lines[n - 1].length > s.cols * .85) was.label += ` ${lines[n].trim()}`
    else if (was) was.more = `${was.more} ${lines[n].trim()}`.trim()
  }
  // a list that is longer than its window starts or ends at another number
  if (choices.some((c, i) => Number(c.number) !== i + 1)) return null
  const about: string[] = []
  for (let n = first - 1, empty = 0; n >= 0 && about.length < MOST_ABOUT; n--) {
    if (/^[─╭]/.test(s.rows[n].text)) break
    const line = lines[n].replace(/^[│╭╰╌─\s]*[─╌╮╯]+\s*$/, '').replace(/^\s*│ ?/, '')
    empty = line.trim() ? 0 : empty + 1
    if (empty > 1 && about.some((a) => a.trim()) && agent === 'codex') break
    about.unshift(line.trim())
  }
  const text = about.join('\n').replace(/\n{3,}/g, '\n\n').trim().split('\n')
  return { about: text, choices, at, many: choices.some((c) => /^\[[ x✓√✔]\]/i.test(c.label)), key: JSON.stringify([text, choices]) }
}

/** How Claude asks before it acts, from the line under its box. */
export const modeOf = (s: Screen): string | null => /\b(manual|accept edits|plan|auto|bypass permissions)(?: mode)? on\b/.exec(s.rows.map((r) => r.text).filter((t) => t.trim()).slice(-4).join(' ').toLowerCase())?.[1] ?? null

/** Without the space that all lines begin with, and without empty ones around them. */
function tidy(lines: string[]) {
  const n = Math.min(...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length))
  return lines.map((l) => l.slice(n).trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '')
}
/** A page an agent shows instead of its box, such as its usage. */
export function pageOf(s: Screen): string | null {
  const lines = s.rows.map((r) => r.text)
  let start = lines.findLastIndex((l) => RULE.test(l)) + 1
  // Codex draws no line above it, but it leaves two empty ones
  if (!start) start = Math.max(0, lines.findIndex((l, n) => n > 0 && !l.trim() && !lines[n - 1].trim() && lines.slice(n).some((x) => x.trim())))
  const rest = lines.slice(start)
  return rest.some((l) => l.trim()) ? tidy(rest) : null
}
/** The lines between a command and the agent's box, which is the last thing there. */
export function printedAfter(lines: string[], command: string): string {
  const end = lines.findLastIndex((l) => MARK.test(l) || l.startsWith('╻')), from = lines.slice(0, Math.max(0, end)).findLastIndex((l) => MARK.test(l) && l.slice(1).trim() === command)
  const rest = from < 0 ? [] : lines.slice(from + 1, end).filter((l) => !RULE.test(l)).map((l) => l.replace('⎿', ' '))
  return rest.some((l) => l.trim()) ? tidy(rest) : ''
}
