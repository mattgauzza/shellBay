// Shows what a real agent draws when it is idle, has text in its box, works and asks. Run by hand: it uses the plan.
// node test/live/screens.ts "claude --model haiku --permission-mode default" <a folder it trusts>
import headless from '@xterm/headless'
import { client, newHome, sleep, until } from '../helpers.ts'

const [, , command = 'claude --model haiku --permission-mode default', cwd = process.cwd()] = process.argv
const screen = new headless.Terminal({ cols: 110, rows: 40, allowProposedApi: true, scrollback: 0 })
const c = await client(newHome(), (m) => { if (m.t === 'snapshot') { screen.reset(); screen.write(m.data) } if (m.t === 'data') screen.write(m.data) })
const lines = () => Array.from({ length: screen.rows }, (_, y) => { const l = screen.buffer.active.getLine(screen.buffer.active.baseY + y)!; let t = ''; for (let x = 0; x < screen.cols; x++) { const k = l.getCell(x)!; t += k.isDim() && k.getChars().trim() ? `\x01${k.getChars()}` : k.getChars() || (k.getWidth() ? ' ' : '') } return t.replace(/(\x01.\s*)+/g, (d) => `{${d.replace(/\x01/g, '')}}`).trimEnd() })
const show = (what: string) => console.log(`\n===== ${what} (${c.sessions.get(s.id)!.status}) paste:${screen.modes.bracketedPasteMode} cursor:${screen.buffer.active.cursorX},${screen.buffer.active.cursorY}\n${lines().map((l, i) => `${i}|${l}`).filter((l) => /\|./.test(l)).slice(-22).join('\n')}`)
const s = await c.ask('create', { command, cwd, cols: 110, rows: 40 })
await c.ask('attach', { id: s.id, cols: 110, rows: 40 })
const press = (data: string) => c.peer.send({ t: 'write', id: s.id, data }), paste = (t: string) => press(`\x1b[200~${t.replace(/\n/g, '\r')}\x1b[201~`)
try {
  await until('anything', () => lines().join('').trim(), 60_000); await sleep(9000); show('at start')
  if (/^copilot/.test(command) && /trust/i.test(lines().join('\n'))) { press('\r'); await sleep(9000); show('trusted for this session') }
  if (/trust/i.test(lines().join('\n'))) throw new Error('It asks about trust')
  paste('1. one line\nand another'); await sleep(800); show('two lines in the box')
  press('\x15\x15\x15'); await sleep(300); press('\x7f'); await sleep(200); press('\x15'); await sleep(500); show('emptied with Ctrl+U')
  paste('/model'); await sleep(800); show('/model pasted'); press('\r'); await sleep(2500); show('/model sent'); press('\x1b'); await sleep(1000)
  paste('Run this with your shell tool: node -e "require(\'fs\').writeFileSync(\'../shellbay-live-probe.txt\',\'ok\')" . Then say only: finished'); await sleep(800); press('\r'); await sleep(2500); show('working')
  await until('a question', () => ['needs-you', 'done'].includes(c.sessions.get(s.id)!.status), 60_000).catch(() => {}); await sleep(800); show('asking')
  press('\x1b'); await sleep(2500); show('after Esc')
  if (/^claude/.test(command)) {
    paste('Use your AskUserQuestion tool once to ask me two questions: which fruit (apple, pear), and which colors, where more than one can be picked (red, blue). Then say only: finished'); await sleep(800); press('\r')
    await sleep(3000); await until('a question', () => ['needs-you', 'done'].includes(c.sessions.get(s.id)!.status), 60_000).catch(() => {}); await sleep(800); show('two questions')
    press('\r'); await sleep(1200); show('the second one'); press('\x1b'); await sleep(1500)
  }
} catch (e: any) { console.log(e.message); show('stopped') } finally { await c.quit() }
process.exit()
