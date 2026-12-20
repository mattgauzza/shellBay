// A stand-in for Claude that draws what Claude draws, so the chat page can be tried without the real one. What it is told:
// "ask" makes it ask for permission, "slow" keeps it working until Esc. Everything it gets goes to told.txt.
import fs from 'node:fs'
import path from 'node:path'
const [log, told, ...args] = process.argv.slice(2), out = (t) => process.stdout.write(t), rule = '─'.repeat(60)
if (args[0] === 'mcp' && args[1] === 'list') { // the tools it is connected to
  out('Checking MCP server health…\n\nnotes: node C:\\tools\\notes.mjs - ✔ Connected\nclaude.ai Slack: https://mcp.slack.com/mcp - ! Needs authentication\n'); process.exit(0)
}
if (args.includes('-p')) { // it is only asked what it has
  process.stdin.once('data', () => { out(JSON.stringify({ type: 'control_response', response: { response: { commands: [{ name: 'compact', description: 'x' }, { name: 'tidy-up', description: 'Sorts the imports of a file', argumentHint: '<file>' }] } } }) + '\n'); process.exit(0) })
  await new Promise(() => {})
}
const at = args.indexOf('--settings'), hook = at >= 0 ? JSON.parse(fs.readFileSync(args[at + 1], 'utf8')).hooks.Stop[0].hooks[0] : null, id = path.basename(log, '.jsonl')
const report = (hook_event_name, more = {}) => hook && fetch(hook.url, { method: 'POST', headers: { ...hook.headers, 'content-type': 'application/json' }, body: JSON.stringify({ hook_event_name, session_id: id, ...more }) }).catch(() => {})
const write = (o) => fs.appendFileSync(log, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n')
const say = (text) => write({ type: 'assistant', message: { id: `m${Date.now()}`, model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 41000, output_tokens: 20 }, content: [{ type: 'text', text }] } })
let hint = null, box = '', asks = false, mark = 0, work = null, page = 0, mode = 0, printed = ''
const MODES = ['⏸ manual mode on', '⏵⏵ accept edits on', '⏸ plan mode on']
const CHOICES = ['Yes', 'Yes, and do not ask again for: npm *', 'No']
function draw() {
  out('\x1b[2J\x1b[H\x1b[?2004hPretend Claude\r\n\r\n')
  if (asks) return out(`${rule}\r\n Bash command\r\n\r\n npm test -- cart\r\n\r\n Do you want to proceed?\r\n${CHOICES.map((c, i) => ` ${i === mark ? '>' : ' '} ${i + 1}. ${c}`).join('\r\n')}\r\n\r\n esc to cancel\x1b[${9 + mark};2H`)
  if (page) return out(`> /usage\r\n\r\n${rule}\r\n  ${page === 1 ? '[Usage]  Stats' : 'Usage  [Stats]'}\r\n\r\n  Current week\r\n  ████░░░░ 42% used\r\n\r\n  ←/→ to switch · esc to close\x1b[3;1H`)
  const lines = box.split('\n'), up = printed ? printed.split('\n').length : 0
  if (printed) out(`${printed.replaceAll('\n', '\r\n')}\r\n`)
  out(`${rule}\r\n> ${box ? lines.join('\r\n  ') : `\x1b[2m${hint ?? 'Try "fix the tests"'}\x1b[0m`}\r\n${rule}\r\n  ${MODES[mode]}\x1b[${3 + up + lines.length};${3 + lines.at(-1).length}H`)
}
const end = (text) => { clearTimeout(work); work = null; say(text); void report('Stop', { last_assistant_message: text }); draw() }
function enter() {
  if (asks) { asks = false; fs.appendFileSync(told, `[picked ${mark + 1}]\n`); return end(`You picked ${mark + 1}.`) }
  const text = box; box = ''
  if (!text) return draw()
  fs.appendFileSync(told, `${JSON.stringify(text)}\n`)
  // like Claude, it can suggest what to say next
  hint = /what next/.test(text) ? 'merge and push the branch' : null
  if (text === '/usage') { page = 1; return draw() }
  printed = text === '/context' ? '> /context\n  ⎿  Context: 12% used\n     Skills: 3' : ''
  if (text.startsWith('/')) return draw()
  write({ type: 'user', entrypoint: 'cli', cwd: process.cwd(), message: { content: text } })
  // like Claude, it says where each picture came from in a line of its own
  if (pictures.length) write({ type: 'user', isMeta: true, message: { content: pictures.splice(0).map((f) => ({ type: 'text', text: `[Image: source: ${f}]` })) } })
  void report('UserPromptSubmit', { prompt: text }); draw()
  if (text === 'ask') setTimeout(() => { asks = true; mark = 0; void report('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test -- cart' } }); draw() }, 400)
  else work = setTimeout(() => end(`**Done** with ${text.split('\n')[0]}`), text === 'slow' ? 60_000 : 700)
}
process.stdin.setRawMode(true); process.stdin.setEncoding('utf8')
let left = '', pictures = [], reading = null
process.stdin.on('data', (d) => {
  left += d
  while (left) {
    const p = /^\x1b\[200~([\s\S]*?)\x1b\[201~/.exec(left)
    // like Claude, a picture whose path is pasted on its own is taken as a picture
    const picture = p && /^\s*[a-z]:\\[^\n]+\.(png|jpe?g|gif|webp)$/i.exec(p[1])
    // like Claude, it shows the path while it reads the picture. What is pasted meanwhile joins it, and then neither is a picture
    if (reading) { clearTimeout(reading.t); reading = null }
    if (picture && !asks && !/[a-z]:\\[^\s\]]*$/i.test(box)) {
      const f = p[1].trim(), from = box.length
      box += f; left = left.slice(p[0].length); draw()
      reading = { t: setTimeout(() => { reading = null; fs.appendFileSync(told, `[picture ${f}]\n`); pictures.push(f); box = box.slice(0, from) + `[Image #${(box.match(/\[Image #/g) ?? []).length + 1}]`; draw() }, 400) }
      continue
    }
    if (p) { if (!asks) box += p[1].replace(/\r\n?/g, '\n'); left = left.slice(p[0].length); draw(); continue }
    if (left.startsWith('\x1b[200~')) return // the rest comes
    if (left.startsWith('\x1b[Z')) { mode = (mode + 1) % 3; left = left.slice(3); draw(); continue }
    const side = /^\x1b(?:\[|O)([CD])/.exec(left)
    if (side) { if (page) page = side[1] === 'C' ? 2 : 1; left = left.slice(side[0].length); draw(); continue }
    const arrow = /^\x1b(?:\[|O)([AB])/.exec(left)
    if (arrow) { if (asks) mark = Math.max(0, Math.min(2, mark + (arrow[1] === 'B' ? 1 : -1))); left = left.slice(arrow[0].length); draw(); continue }
    if (left.startsWith('\x1bv')) { box += '[Image #1] '; left = left.slice(2); draw(); continue }
    const other = /^\x1b\[[?0-9;]*[A-Za-z]/.exec(left)
    if (other) { left = left.slice(other[0].length); continue }
    const c = left[0]; left = left.slice(1)
    if (c === '\r') enter()
    else if (c === '\x1b' && page) { page = 0; printed = '> /usage\n  ⎿  Settings dialog dismissed'; draw() }
    else if (c === '\x1b') { if (work) { clearTimeout(work); work = null; fs.appendFileSync(told, '[stopped]\n'); void report('Interrupt'); draw() } }
    else if (c === '\x03') process.exit(0)
    else if (c >= ' ') { if (!asks) box += c; draw() }
  }
})
setTimeout(draw, 500)
