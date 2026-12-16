// Runs a real agent in a real keeper and checks that each permission prompt is noticed.
// Uses your own account. It stops at a "trust this folder" question instead of answering it, so give it a folder the agent already trusts.
// Run with: LIVE_IN=<folder outside git> node test/live/agents.ts claude|codex|copilot [normal|auto] [how many prompts] [extra options]
import headless from '@xterm/headless'
import fs from 'node:fs'
import path from 'node:path'
import { client, newHome, sleep, until } from '../helpers.ts'

const [, , agent = 'claude', mode = 'normal', count = '20', more = ''] = process.argv, wanted = Number(count)
const root = process.env.LIVE_IN!, cwd = path.join(root, `live-${agent}-${mode}-${Date.now()}`)
fs.mkdirSync(cwd, { recursive: true })
const trust = `-c "projects.'${cwd.toLowerCase()}'.trust_level='trusted'"`
const COMMANDS: Record<string, string> = {
  'claude normal': 'claude --model haiku --permission-mode default', 'claude auto': 'claude --model haiku --permission-mode acceptEdits',
  'codex normal': `codex --sandbox read-only --ask-for-approval on-request ${trust}`, 'codex auto': `codex --sandbox workspace-write --ask-for-approval on-request ${trust}`,
  'copilot normal': 'copilot', 'copilot auto': 'copilot --allow-tool write'
}
const steps = Array.from({ length: wanted }, (_, i) => `step${i + 1}.txt`)
const task = mode === 'normal'
  ? `This is a test of permission prompts. Create ${wanted} files named step1.txt to step${wanted}.txt in the current folder, each containing the word ok. Create them strictly one at a time with your file editing tool: one tool call per file, and wait for each to finish before the next. Never create two in one call and do not use a script. If one is refused, go on with the next. Say only: finished`
  : `This is a test of permission prompts. Run these ${wanted} shell commands strictly one at a time, one tool call each, asking for permission when needed: ${steps.map((s) => `node -e "require('fs').writeFileSync('../shellbay-live-${s}','ok')"`).join(' ; then ')} . Never join them and do not use a script. Say only: finished`

const screen = new headless.Terminal({ cols: 120, rows: 40, allowProposedApi: true, scrollback: 0 })
const c = await client(newHome(), (m) => { if (m.t === 'snapshot') { screen.reset(); screen.write(m.data) } if (m.t === 'data') screen.write(m.data) })
const visible = () => Array.from({ length: screen.rows }, (_, i) => screen.buffer.active.getLine(screen.buffer.active.baseY + i)?.translateToString(true) ?? '').join('\n')
const asking = () => /(^|\n)[^\n\w]{0,8}1\. (Yes|Allow|Approve|Run)/i.test(visible())
const began = Date.now(), say = (...a: unknown[]) => console.log(`${((Date.now() - began) / 1000).toFixed(1)}s`, ...a)
const s = await c.ask('create', { command: `${COMMANDS[`${agent} ${mode}`]} ${more}`.trim(), cwd, cols: 120, rows: 40 }), status = () => c.sessions.get(s.id)!.status
await c.ask('attach', { id: s.id, cols: 120, rows: 40 })
const press = (data: string) => c.peer.send({ t: 'write', id: s.id, data })
let last = ''
const history = setInterval(() => { if (status() !== last) { last = status(); say('status', last, JSON.stringify(c.sessions.get(s.id)!.note)) } }, 20)

try {
  await sleep(8000)
  if (/trust/i.test(visible()) && agent !== 'copilot') { say(visible()); throw new Error('It asks whether to trust this folder') }
  if (asking()) { say('question at start, status', status()); press('\r'); await sleep(5000) } // Copilot: yes, for this session only
  say(visible().split('\n').filter((l) => l.trim()).slice(-12).join('\n'))
  press(`\x1b[200~${task}\x1b[201~`); await sleep(1500); press('\r')
  for (let i = 0; i < 3 && status() === 'idle'; i++) { await sleep(4000); if (status() === 'idle') { say('pressing Enter again\n' + visible().split('\n').filter((l) => l.trim()).slice(-8).join('\n')); press('\r') } }
  const seen: number[] = [], missed: number[] = [], stuck: number[] = []
  let falseAlarms = 0, quietSince = Date.now()
  while (seen.length + missed.length < wanted && Date.now() - quietSince < 90_000) {
    if (!asking()) {
      if (status() === 'needs-you') { await sleep(1500); if (!asking() && status() === 'needs-you') { falseAlarms++; say('FALSE ALARM?', visible().slice(-900)); await until('it to clear', () => status() !== 'needs-you' || asking(), 20_000).catch(() => {}) } }
      if (status() === 'done' || status() === 'idle') { await sleep(3000); if (!asking() && status() !== 'working' && seen.length + missed.length) break }
      await sleep(20); continue
    }
    const n = seen.length + missed.length + 1, at = Date.now()
    await until('notice', () => status() === 'needs-you', 3000).then(() => seen.push(Date.now() - at), () => { missed.push(n); say('MISSED', n, visible()) })
    if (n === 1) say('first prompt:\n' + visible().split('\n').filter((l) => l.trim()).slice(-14).join('\n'))
    await sleep(500)
    const esc = n === wanted, before = visible(), pressed = Date.now()
    press(esc ? '\x1b' : '\r')
    await until('the prompt to leave', () => visible() !== before && (!asking() || status() !== 'needs-you'), 15_000).catch(() => say('prompt did not leave'))
    await until('the status to move on', () => status() !== 'needs-you' || asking(), 5000).catch(() => { stuck.push(n); say('STUCK', n, esc ? 'after Esc' : '') })
    if (esc) say(`after Esc: ${status()} in ${Date.now() - pressed} ms`)
    await sleep(700)
    quietSince = Date.now()
  }
  if (status() === 'working') await until('the turn to end', () => status() !== 'working', 90_000).catch(() => say('turn did not end'))
  await sleep(1500)
  const end = c.sessions.get(s.id)!
  say('RESULT', JSON.stringify({ agent, mode, prompts: seen.length + missed.length, noticed: seen.length, slowestMs: Math.max(0, ...seen), missed, stuck, falseAlarms, endStatus: end.status, title: end.title, chatId: end.chatId, weak: end.weak }))
  if (!seen.length) say(visible())
} finally {
  clearInterval(history)
  await c.quit()
}
process.exit()
