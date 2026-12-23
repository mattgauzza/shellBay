// Pretend agents for the demo recording (scripts/demo.mjs). The first argument says which: claude speaks Claude Code's stream-json, codex speaks Codex's app server.
// Each plays a script chosen by what it is first told. Claude writes its chat log where the real one does, as the app reads the chat back from it.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'

const agent = process.argv[2], cwd = process.cwd()
// what went wrong, next to the projects, for whoever records the demo
const oops = (e) => { try { fs.appendFileSync(path.join(cwd, '..', 'demo-agent.log'), `${new Date().toISOString()} ${agent} ${e?.stack ?? e}\nargs: ${JSON.stringify(process.argv.slice(2))}\n`) } catch { /* nowhere to write */ } }
process.on('uncaughtException', oops); process.on('unhandledRejection', oops)
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const words = (text) => text.match(/\S+\s*/g)
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined }
const told = []
let waiters = new Map()

/** shellBay's own tools, started the way the agent was told to start them, to send another chat a message. */
async function tell(to, message) {
  let command, args
  if (agent === 'claude') ({ command, args } = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.shellbay)
  else { command = process.argv.find((a) => a.startsWith('mcp_servers.shellbay.command=')).split('=').slice(1).join('=').replace(/^'|'$/g, ''); args = ['--tools'] }
  const p = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const answers = new Map()
  readline.createInterface({ input: p.stdout }).on('line', (l) => { try { const m = JSON.parse(l); answers.get(m.id)?.(m) } catch { /* not ours */ } })
  const call = (id, method, params) => new Promise((r) => { answers.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
  await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'demo', version: '1' } })
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const r = await call(2, 'tools/call', { name: 'send_message', arguments: { to, message } })
  p.kill()
  return r.result?.content?.[0]?.text ?? 'Sent.'
}

// ---- Claude
const chatId = arg('--session-id') ?? arg('--resume')
const logFile = agent === 'claude' && chatId && path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${chatId}.jsonl`)
const log = (o) => { if (!logFile) return; fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.appendFileSync(logFile, JSON.stringify({ timestamp: new Date().toISOString(), sessionId: chatId, cwd, ...o }) + '\n') }
let n = 0, block = 0
const claude = {
  async say(text) {
    send({ type: 'stream_event', event: { type: 'content_block_start', index: block, content_block: { type: 'text', text: '' } } })
    for (const w of words(text)) { send({ type: 'stream_event', event: { type: 'content_block_delta', index: block, delta: { type: 'text_delta', text: w } } }); await sleep(75) }
    block++
    await sleep(900) // a moment to read it
    log({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  },
  async step(name, input, result, ms = 800) {
    const id = `toolu_${++n}`
    const use = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } }
    send(use); log(use)
    const got = typeof result === 'function' ? await result() : (await sleep(ms), result)
    const back = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: got }] } }
    send(back); log(back)
    await sleep(200)
  },
  async ask(name, input) {
    const id = `toolu_${++n}`
    send({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
    send({ type: 'control_request', request_id: `ask-${id}`, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id } })
    await new Promise((r) => waiters.set(`ask-${id}`, r))
  },
  end() {
    send({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.31, unifiedWindows: { five_hour: { utilization: 0.31, resetsAt: Math.floor(Date.now() / 1000) + 7200, status: 'allowed' }, seven_day: { utilization: 0.14, resetsAt: Math.floor(Date.now() / 1000) + 400000, status: 'allowed' } } } })
    send({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
}

const scripts = {
  // an earlier talk about the project, so the chat has something in it before the shot
  async tour(a) {
    await a.say('This is the storefront. The cart lives in src/cart and the checkout page in src/checkout.')
    await a.step('Read', { file_path: path.join(cwd, 'package.json') }, fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))
    await a.say('Tests run with npm test, and npm run preview serves the store on port 4173.')
    await a.say('The branch is fix/cart-rounding, with nothing changed yet.')
    a.end()
  },
  // fixes the cart total, takes a message sent while it works, and tells the chat on the orders API
  async cart(a) {
    const total = path.join(cwd, 'src/cart/total.ts')
    await a.say('I\'ll find where the total is worked out.')
    await a.step('Read', { file_path: total }, fs.readFileSync(total, 'utf8'))
    await a.say('Each line is rounded before they are added, so cents drift. I\'ll round once at the end.')
    const before = fs.readFileSync(total, 'utf8'), after = 'import type { Line } from \'./types\'\n\nexport function total(lines: Line[]) {\n  const cents = lines.reduce((sum, l) => sum + l.price * l.count * 100, 0)\n  return Math.round(cents) / 100\n}\n'
    fs.writeFileSync(total, after)
    await a.step('Edit', { file_path: total, old_string: before.split('\n').slice(2).join('\n'), new_string: after.split('\n').slice(2).join('\n') }, 'The file was updated.', 1200)
    await a.step('Bash', { command: 'npm test -- cart', description: 'Run the cart tests' }, ' PASS  src/cart/total.test.ts\n\nTests  6 passed (6)', 2000)
    if (told.some((t) => /checkout/i.test(t))) {
      await a.step('Read', { file_path: path.join(cwd, 'src/checkout/summary.tsx') }, 'export const Summary = ({ lines }) => <Price value={total(lines)} />')
      await a.say('Checkout uses the same total, so it is fixed there too.')
    }
    await a.say('Fixed, and all 6 cart tests pass.')
    await a.step('mcp__shellbay__send_message', { to: 'Order totals', message: 'I changed the cart to add whole cents and round once at the end. Does the orders API round each line? If it does, the two totals can differ by a cent.' }, () => tell('Order totals', 'I changed the cart to add whole cents and round once at the end. Does the orders API round each line? If it does, the two totals can differ by a cent.'))
    await a.say('I asked the orders chat to check its totals too.')
    a.end()
  },
  // asks before it runs a command, and waits
  async docs(a) {
    await a.say('I\'ll add the rounding rule to the README and check the docs still build.')
    await a.step('Edit', { file_path: path.join(cwd, 'README.md'), old_string: '## Prices\n', new_string: '## Prices\n\nTotals add whole cents and round once.\n' }, 'The file was updated.', 600)
    await a.ask('Bash', { command: 'npm run docs', description: 'Build the docs' })
  },
  // starts a preview server and leaves it running
  async preview(a) {
    await a.say('I\'ll start a preview of the store.')
    await a.step('Bash', { command: 'npm run preview', description: 'Start the preview server', run_in_background: true }, () => {
      const server = path.join(cwd, 'preview.cjs')
      fs.writeFileSync(server, `require('http').createServer((q,r)=>r.end('storefront')).listen(4173,'127.0.0.1')`)
      spawn('cmd.exe', ['/d', '/c', 'node preview.cjs'], { stdio: 'ignore', windowsHide: true, detached: false })
      return sleep(900).then(() => 'Local: http://localhost:4173/')
    })
    await a.say('The preview is on http://localhost:4173.')
    a.end()
  }
}

// ---- Codex
let turns = 0, THREAD = crypto.randomUUID()
// its log, where the real one writes it
const rollout = () => { const d = new Date(), day = path.join(process.env.CODEX_HOME, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')); fs.mkdirSync(day, { recursive: true }); return path.join(day, `rollout-${d.toISOString().slice(0, 19).replaceAll(':', '-')}-${THREAD}.jsonl`) }
let rolloutFile
const record = (type, payload) => { rolloutFile ??= rollout(); fs.appendFileSync(rolloutFile, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n') }
const codex = (turn) => {
  const note = (method, params) => send({ jsonrpc: '2.0', method, params })
  let m = 0
  return {
    async say(text) { const id = `msg-${++m}`; note('item/started', { threadId: THREAD, turnId: turn.id, item: { type: 'agentMessage', id } }); for (const w of words(text)) { note('item/agentMessage/delta', { threadId: THREAD, turnId: turn.id, itemId: id, delta: w }); await sleep(75) } await sleep(900); note('item/completed', { threadId: THREAD, turnId: turn.id, item: { type: 'agentMessage', id, text } }); record('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }) },
    async step(command, output, ms = 900) {
      const item = { type: 'commandExecution', id: `exec-${++m}`, command, commandActions: [{ type: 'unknown', command }] }
      note('item/started', { threadId: THREAD, turnId: turn.id, item: { ...item, status: 'inProgress' } })
      record('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['pwsh', '-Command', command] }) })
      await sleep(ms)
      note('item/completed', { threadId: THREAD, turnId: turn.id, item: { ...item, status: 'completed', aggregatedOutput: output, exitCode: 0 } })
    },
    end() { note('turn/completed', { threadId: THREAD, turn: { ...turn, status: 'completed', error: null } }) }
  }
}
const codexScripts = {
  async orders(a, text) {
    if (!/Message from/.test(text)) { await a.say('Ready. The orders API is on main and its tests pass.'); return a.end() }
    await a.say('I\'ll check how orders adds up a total.')
    await a.step('rg -n "round" src/orders', 'src/orders/total.ts:6:    sum + Math.round(line.price * line.count * 100) / 100')
    await a.say('It rounds each line too. I\'ll round once at the end, like the cart.')
    await a.step('npm test -- orders', 'Tests  14 passed (14)', 1600)
    await a.say('Done. All 14 orders tests pass.')
    a.end()
  }
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (agent === 'claude') {
    if (m.type === 'control_response') return waiters.get(String(m.response.request_id))?.(m.response.response)
    if (m.type === 'control_request') {
      const response = m.request.subtype === 'initialize' ? { commands: [], models: [{ value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default', description: 'For most work', supportedEffortLevels: ['low', 'high'] }], current_permission_mode: 'acceptEdits' } : {}
      return send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
    }
    if (m.type !== 'user') return
    const text = String(m.message.content)
    told.push(text)
    log({ type: 'user', entrypoint: 'sdk-cli', message: { role: 'user', content: text } })
    if (told.length > 1) return // read at its next step
    send({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', permissionMode: 'acceptEdits' })
    const which = /look around/i.test(text) ? 'tour' : /cart total/i.test(text) ? 'cart' : /README/i.test(text) ? 'docs' : 'preview'
    await scripts[which](claude)
    return
  }
  // codex
  if (m.id !== undefined && !m.method) return
  const ok = (result) => send({ jsonrpc: '2.0', id: m.id, result }), p = m.params ?? {}
  const thread = { thread: { id: p.threadId ?? THREAD }, model: p.model ?? 'gpt-6.3', reasoningEffort: 'medium', sandbox: { type: 'workspaceWrite' } }
  switch (m.method) {
    case 'initialize': return ok({ userAgent: 'codex-demo' })
    case 'model/list': return ok({ data: [{ model: 'gpt-6.3', displayName: 'GPT-6.3', description: 'For most work', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] }], nextCursor: null })
    case 'permissionProfile/list': return ok({ data: [{ id: ':workspace', allowed: true }], nextCursor: null })
    case 'thread/start': case 'thread/resume':
      if (p.threadId) THREAD = p.threadId
      if (m.method === 'thread/start') record('session_meta', { id: THREAD, cwd, source: 'cli', originator: 'codex_cli_rs' })
      return ok({ ...thread, thread: { id: THREAD } })
    case 'turn/start': {
      const turn = { id: `turn-${++turns}` }, text = p.input.map((i) => i.text).join('')
      record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
      ok({ turn })
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId: THREAD, turn: { ...turn, status: 'inProgress' } } })
      await codexScripts.orders(codex(turn), text)
    }
  }
})
