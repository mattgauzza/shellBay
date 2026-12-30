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
const at = args.indexOf('--settings'), settings = at >= 0 ? JSON.parse(fs.readFileSync(args[at + 1], 'utf8')) : null, hook = settings ? settings.hooks.Stop[0].hooks[0] : null, id = path.basename(log, '.jsonl')
const report = (hook_event_name, more = {}) => hook && fetch(hook.url, { method: 'POST', headers: { ...hook.headers, 'content-type': 'application/json' }, body: JSON.stringify({ hook_event_name, session_id: id, ...more }) }).catch(() => {})
const write = (o) => fs.appendFileSync(log, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n')
const say = (text) => write({ type: 'assistant', message: { id: `m${Date.now()}`, model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 41000, output_tokens: 20 }, content: [{ type: 'text', text }] } })
let hint = null, box = '', asks = false, mark = 0, work = null, page = 0, mode = 0, printed = ''
const MODES = ['⏸ manual mode on', '⏵⏵ accept edits on', '⏸ plan mode on']
const CHOICES = ['Yes', 'Yes, and do not ask again for: npm *', 'No']
// like Claude's own questions: one with a choice to type, then one where more than one can be picked
let quiz = null, writing = false
const QUIZ = [{ ask: 'Which fruit?', choices: ['Apple', 'Pear', 'Type something else'] }, { ask: 'Which colors?', choices: ['Red', 'Blue', 'Type something else'], many: true }]
function drawQuiz() {
  const q = QUIZ[quiz.tab], rows = q.choices.flatMap((c, i) => {
    const label = q.many ? `[${quiz.colors.has(i) ? '✔' : ' '}] ${c}` : i === 2 && quiz.typing ? quiz.typing : c
    return [`  ${i === quiz.mark ? '>' : ' '} ${i + 1}. ${label}`, ...(i < 2 ? [`       Choose ${c.toLowerCase()}`] : [])]
  })
  if (q.many) rows.push(`     ${quiz.mark === 3 ? '>' : ' '} Next`)
  out(`${rule}\r\n  Ask  ${quiz.tab ? 'Fruit √   Colors' : 'Fruit   Colors'}   Submit\r\n  ${q.ask}\r\n${rows.join('\r\n')}\r\n  ↑/↓ to navigate · ←/→ to switch · ${q.many ? 'space to toggle' : 'enter to select'} · esc to cancel\x1b[${3 + 3 + (quiz.mark < 2 ? quiz.mark * 2 : quiz.mark + 2)};3H`)
}
function quizKey(k) {
  const q = QUIZ[quiz.tab], last = q.many ? 3 : 2
  const next = () => { if (quiz.tab === 0) { quiz.tab = 1; quiz.mark = 0 } else { const colors = [...quiz.colors].sort().map((i) => q.choices[i]).join('+') || 'none'; fs.appendFileSync(told, `[answered ${quiz.fruit} ${colors}]\n`); write({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'quiz', content: 'Your questions have been answered' }] }, toolUseResult: { questions: QUIZ.map((x) => ({ question: x.ask })), answers: { 'Which fruit?': quiz.fruit, 'Which colors?': colors.replace('+', ', ') } } }); quiz = null; return end(`Got ${colors}.`) } draw() }
  if (k === 'up' || k === 'down') { quiz.mark = Math.max(0, Math.min(last, quiz.mark + (k === 'down' ? 1 : -1))); return draw() }
  if (k === 'right') return next()
  if (k === ' ' && q.many && quiz.mark < 3) { quiz.colors.has(quiz.mark) ? quiz.colors.delete(quiz.mark) : quiz.colors.add(quiz.mark); return draw() }
  if (k === '\r') { if (q.many) { if (quiz.mark === 3) return next(); return } if (quiz.mark === 2 && !quiz.typing) return; quiz.fruit = quiz.mark === 2 ? quiz.typing : q.choices[quiz.mark]; return next() }
  if (k === '\x7f' && !q.many && quiz.mark === 2) { quiz.typing = quiz.typing.slice(0, -1); return draw() }
  if (k.length === 1 && k >= ' ' && !q.many && quiz.mark === 2) { quiz.typing += k; return draw() }
}
function draw() {
  out('\x1b[2J\x1b[H\x1b[?2004hPretend Claude\r\n\r\n')
  if (quiz) return drawQuiz()
  if (asks) return out(`${rule}\r\n Bash command\r\n\r\n npm test -- cart\r\n\r\n Do you want to proceed?\r\n${CHOICES.map((c, i) => ` ${i === mark ? '>' : ' '} ${i + 1}. ${c}`).join('\r\n')}\r\n\r\n esc to cancel\x1b[${9 + mark};2H`)
  if (page) return out(`> /usage\r\n\r\n${rule}\r\n  ${page === 1 ? '[Usage]  Stats' : 'Usage  [Stats]'}\r\n\r\n  Current week\r\n  ████░░░░ 42% used\r\n\r\n  ←/→ to switch · esc to close\x1b[3;1H`)
  // like Claude, while it works it shows the step it started and a line that says how far it is
  const doing = work ? (writing ? ['● The cart rounds each line,', '  then adds them up.', '', '✻ Writing… (3s · ↓ 300 tokens · esc to interrupt)'] : ['● Bash(npm test -- cart)', '  ⎿  Running…', '', '✻ Brewing… (12s · ↓ 2.3k tokens · esc to interrupt)']) : []
  const lines = box.split('\n'), up = (printed ? printed.split('\n').length : 0) + doing.length
  if (printed) out(`${printed.replaceAll('\n', '\r\n')}\r\n`)
  if (doing.length) out(`${doing.join('\r\n')}\r\n`)
  out(`${rule}\r\n> ${box ? lines.join('\r\n  ') : `\x1b[2m${hint ?? 'Try "fix the tests"'}\x1b[0m`}\r\n${rule}\r\n  ${MODES[mode]}\x1b[${3 + up + lines.length};${3 + lines.at(-1).length}H`)
}
// like Claude, it runs its status line with what it knows, its plan's limits among it
const statusLine = () => settings?.statusLine && import('node:child_process').then(({ spawn }) => { const [, exe, rest] = /^"([^"]+)"\s*(.*)$/.exec(settings.statusLine.command); const c = spawn(exe, rest.split(' '), { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }); c.stdin.end(JSON.stringify({ session_id: id, rate_limits: { five_hour: { used_percentage: 18, resets_at: Math.floor(Date.now() / 1000) + 3600 }, seven_day: { used_percentage: 79, resets_at: Math.floor(Date.now() / 1000) + 86400 } } })) })
const end = (text) => { clearTimeout(work); work = null; say(text); void report('Stop', { last_assistant_message: text }); void statusLine(); draw() }
function enter() {
  if (asks) { asks = false; fs.appendFileSync(told, `[picked ${mark + 1}]\n`); return end(`You picked ${mark + 1}.`) }
  const text = box; box = ''
  if (!text) return draw()
  fs.appendFileSync(told, `${JSON.stringify(text)}\n`)
  // like Claude, it can suggest what to say next
  hint = /what next/.test(text) ? 'merge and push the branch' : null
  if (text === '/usage') { page = 1; return draw() }
  printed = text === '/context' ? '> /context\n  ⎿  Context: 12% used\n     Skills: 3' : ''
  // like Claude, its own commands are written down with what they printed, and a skill as what was typed
  if (text === '/context') { write({ type: 'system', subtype: 'local_command', content: '<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>' }); write({ type: 'system', subtype: 'local_command', content: '<local-command-stdout>Context: 12% used\n  Skills: 3</local-command-stdout>' }) }
  const skill = /^\/(review)\s*(.*)$/.exec(text)
  if (skill) { write({ type: 'user', message: { content: `<command-message>${skill[1]}</command-message>\n<command-name>/${skill[1]}</command-name>\n<command-args>${skill[2]}</command-args>` } }); void report('UserPromptSubmit', { prompt: text }); work = setTimeout(() => end(`Reviewed ${skill[2]}`), 700); return draw() }
  if (text.startsWith('/')) return draw()
  write({ type: 'user', entrypoint: 'cli', cwd: process.cwd(), message: { content: text } })
  // like Claude, it says where each picture came from in a line of its own
  if (pictures.length) write({ type: 'user', isMeta: true, message: { content: pictures.splice(0).map((f) => ({ type: 'text', text: `[Image: source: ${f}]` })) } })
  void report('UserPromptSubmit', { prompt: text }); draw()
  if (text === 'quiz') setTimeout(() => { quiz = { tab: 0, mark: 0, typing: '', fruit: null, colors: new Set() }; void report('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which fruit?' }] } }); draw() }, 300)
  // like Claude asking to edit a file: the hook has the whole change, more than its screen shows
  else if (text === 'edit ask') setTimeout(() => { asks = true; mark = 0; void report('PermissionRequest', { tool_name: 'Edit', tool_input: { file_path: path.join(process.cwd(), 'cart.ts'), old_string: 'const total = sum', new_string: Array.from({ length: 30 }, (_, i) => `const part${i + 1} = round(sum)`).join('\n') } }); draw() }, 400)
  else if (text === 'ask') setTimeout(() => { asks = true; mark = 0; void report('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test -- cart' } }); draw() }, 400)
  // a command that prints more than the chat shows at first
  else if (text === 'write') { writing = true; work = setTimeout(() => { writing = false; end('The cart rounds each line, then adds them up.') }, 4000); draw() }
  else if (text === 'long out') work = setTimeout(() => { write({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'long1', name: 'Bash', input: { command: 'npm test -- all' } }] } }); write({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'long1', content: Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join('\n') }] } }); end('All of them ran.') }, 300)
  // like Claude when its plan's limit is reached: it says why in a hook and writes nothing to its chat
  else if (text === 'fail') work = setTimeout(() => { work = null; void report('StopFailure', { error: 'rate_limit', error_details: 'You reached your limit. It resets at 4pm' }); draw() }, 400)
  else work = setTimeout(() => end(`**Done** with ${text.split('\n')[0]}`), text === 'slow' ? 60_000 : text === 'a while' ? 5000 : 700)
  if (text === 'slow') draw()
}
process.stdin.setRawMode(true); process.stdin.setEncoding('utf8')
let left = '', pictures = [], reading = null
process.stdin.on('data', (d) => {
  left += d
  while (left) {
    const p = /^\x1b\[200~([\s\S]*?)\x1b\[201~/.exec(left)
    if (quiz) {
      const a = /^\x1b(?:\[|O)([ABCD])/.exec(left)
      if (a) { left = left.slice(a[0].length); quizKey({ A: 'up', B: 'down', C: 'right', D: 'left' }[a[1]]); continue }
      if (left.startsWith('\x1b[200~') && !p) return
      if (p) { left = left.slice(p[0].length); for (const ch of p[1]) quizKey(ch); continue }
      const ch = left[0]; left = left.slice(1); quizKey(ch); continue
    }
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
    if (p) { if (!asks) box += p[1].replace(/\r\n?/g, '\n'); left = left.slice(p[0].length); if (/blink/.test(p[1])) { out('\x1b[2J\x1b[H'); setTimeout(draw, 350) } else draw(); continue }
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
    if (c === '\x1b') fs.appendFileSync(told, '[esc]\n')
    if (c === '\x1b' && page) { page = 0; printed = '> /usage\n  ⎿  Settings dialog dismissed'; draw() }
    else if (c === '\x1b') { if (work) { clearTimeout(work); work = null; fs.appendFileSync(told, '[stopped]\n'); draw() } } // like Claude, it reports nothing when stopped: its status line goes away
    else if (c === '\x03') process.exit(0)
    else if (c === '\x15') { box = box.split('\n').slice(0, -1).join('\n'); draw() } // like Claude, Ctrl+U empties the line
    else if (c >= ' ') { if (!asks) box += c; draw() }
  }
})
setTimeout(draw, 500)
