// Reads every command an agent offers after "/" from its own list, and what some of them draw. Run by hand. It sends no message, so it does not use the plan.
// node test/live/commands.ts codex <a folder it trusts> [/usage /status ...]
import headless from '@xterm/headless'
import { client, newHome, sleep, until } from '../helpers.ts'

const [, , command = 'codex', cwd = process.cwd(), ...tries] = process.argv
if (tries.some((t) => !/^\/[a-z-]+$/.test(t))) throw new Error('Git Bash changes /usage into a path. Set MSYS_NO_PATHCONV=1')
const screen = new headless.Terminal({ cols: 130, rows: 44, allowProposedApi: true, scrollback: 0 })
const c = await client(newHome(), (m) => { if (m.t === 'snapshot') { screen.reset(); screen.write(m.data) } if (m.t === 'data') screen.write(m.data) })
const lines = () => Array.from({ length: screen.rows }, (_, y) => screen.buffer.active.getLine(screen.buffer.active.baseY + y)!.translateToString(true))
const s = await c.ask('create', { command, cwd, cols: 130, rows: 44 })
await c.ask('attach', { id: s.id, cols: 130, rows: 44 })
const press = (data: string) => c.peer.send({ t: 'write', id: s.id, data })
try {
  await until('anything', () => lines().join('').trim(), 60_000); await sleep(9000)
  if (/do you trust/i.test(lines().join('\n'))) throw new Error('It asks about trust')
  press('/'); await sleep(1200)
  const all = new Map<string, string>()
  for (let same = 0; same < 12;) {
    const was = all.size
    for (const l of lines()) { const m = /^\W*\/([a-z][\w:-]*)(?:\s.*?)?\s{2,}(\S.*)$/.exec(l); if (m && !all.has(m[1])) all.set(m[1], m[2]) }
    same = all.size === was ? same + 1 : 0
    press('\x1b[B'); await sleep(70)
  }
  for (const [n, d] of all) console.log(`${n}\t${d.slice(0, 110)}`)
  press('\x1b'); await sleep(300); press('\x7f'); await sleep(500)
  for (const t of tries) {
    press(`\x1b[200~${t}\x1b[201~`); await sleep(900); press('\r'); await sleep(3500)
    console.log(`\n===== ${t} cursor ${screen.buffer.active.cursorX},${screen.buffer.active.cursorY}\n${lines().map((l, i) => `${i}|${l}`).filter((l) => /\|./.test(l)).slice(-32).join('\n')}`)
    press('\x1b'); await sleep(900); press('\x1b'); await sleep(500)
  }
} catch (e: any) { console.log(e.message, lines().join('\n')) } finally { await c.quit() }
process.exit()
