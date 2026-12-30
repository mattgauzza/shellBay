// A pretend Claude or Codex engine for the tests. Its first argument says which.
// Every line it is sent is added to the file ENGINE_FAKE_LOG names, when there is one.
// What it does depends on the message: "hello" replies, "ask" asks to run npm test first, "die" exits with code 3 mid-turn, "slow" works for 60 s, "serve" starts a web server of its own and leaves it running.
import fs from 'node:fs'
import readline from 'node:readline'
import net from 'node:net'
import { spawn } from 'node:child_process'

if (process.env.ENGINE_FAKE_LOG) fs.appendFileSync(process.env.ENGINE_FAKE_LOG, `ARGS ${process.argv.slice(2).join(' ')}\nPID ${process.pid}\n`)
if (process.argv.includes('--help')) { console.log('  --permission-mode <mode>   Permission mode to use\n                             (choices: "manual", "acceptEdits", "plan")'); process.exit(0) }
// started for its terminal rather than as an engine, it only shows that it is there
if (!process.argv.includes('--input-format') && !process.argv.includes('app-server')) { console.log(`Pretend ${process.argv[2]} terminal`); setInterval(() => {}, 1000) }
const agent = process.argv[2], THREAD = '01a29e12-2853-7332-a3e9-ca59478a6ca3'
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const waiting = new Map() // answers we wait for, by id
const answered = (id) => new Promise((r) => waiting.set(String(id), r))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let stop = () => {}, model = null

async function claude(m) {
  if (m.type === 'control_response') return waiting.get(String(m.response.request_id))?.(m.response.response)
  if (m.type === 'control_request') {
    const ok = (response = {}) => out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
    if (m.request.subtype === 'initialize') return ok({ commands: [{ name: 'compact', description: 'Clear the history but keep a summary', argumentHint: '<what to keep>' }, { name: 'review', description: 'Review the change', argumentHint: '' }], models: [{ value: 'default', resolvedModel: 'claude-fake-5', displayName: 'Default', description: 'For most work', supportedEffortLevels: ['low', 'high'] }, { value: 'sonnet', resolvedModel: 'claude-sonnet-fake', displayName: 'Sonnet', description: 'For simpler tasks', supportedEffortLevels: ['low'] }], current_permission_mode: 'manual' })
    if (m.request.subtype === 'set_model') { model = m.request.model === 'sonnet' ? 'claude-sonnet-fake' : 'claude-fake-5'; return ok() }
    if (m.request.subtype === 'interrupt') { ok(); return stop() }
    return ok()
  }
  if (m.type !== 'user') return
  if (process.env.ENGINE_FAKE_LOG) fs.appendFileSync(process.env.ENGINE_FAKE_LOG, `SAID ${JSON.stringify(String(m.message.content))}\n`)
  const text = String(m.message.content), say = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } })
  // its limits come just before the end of a turn, as the real one's do
  const end = (error) => (out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.29, unifiedWindows: { five_hour: { utilization: 0.29, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' }, seven_day: { utilization: 0.12, resetsAt: Math.floor(Date.now() / 1000) + 86400, status: 'allowed' } } } }), out({ type: 'result', subtype: error ? 'error_during_execution' : 'success', is_error: !!error, result: error ?? 'done', modelUsage: { [model ?? 'claude-fake-5']: { contextWindow: 200000 } } }))
  out({ type: 'system', subtype: 'init', model: model ?? 'claude-fake-5', permissionMode: 'manual' })
  // a command it answers itself comes as a whole message, with nothing streamed, as the real one's does
  if (text.startsWith('/')) { out({ type: 'assistant', message: { content: [{ type: 'text', text: `There is nothing to ${text.slice(1)} yet.` }] } }); return end() }
  if (text.includes('quit')) { say('Starting.'); process.stderr.write('Error: the account has no credit left\n'); await sleep(200); process.exit(0) }
  if (text.includes('pause')) { await sleep(3000); say('Hello from the engine.'); return end() }
  if (text.includes('serve')) {
    // a server started from a shell, as an agent runs one, which ends when its test's log is deleted (or after five minutes), so no test leaves it running, which needs what that shell gave it. It will not start where a file named "refuse" is
    const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
    fs.writeFileSync('server.js', `const fs=require('fs'),port=+process.argv[2];if(process.env.FAKE_NEEDS!=='yes'||fs.existsSync('refuse'))process.exit(1);require('http').createServer((q,r)=>r.end('up')).listen(port,'127.0.0.1',()=>{if(process.env.ENGINE_FAKE_LOG)fs.appendFileSync(process.env.ENGINE_FAKE_LOG,'SERVE '+port+' '+process.pid+'\\n')});const born=Date.now();setInterval(()=>{if(Date.now()-born>300000||(process.env.ENGINE_FAKE_LOG&&!fs.existsSync(process.env.ENGINE_FAKE_LOG)))process.exit(0)},1000)`)
    spawn('cmd.exe', ['/d', '/c', `node server.js ${port}`], { stdio: 'ignore', windowsHide: true, env: { ...process.env, FAKE_NEEDS: 'yes' } })
    // and a helper of its own that listens too, which is not something it was asked to run
    spawn(process.execPath, ['-e', `require('net').createServer().listen(0,'127.0.0.1',function(){require('fs').appendFileSync(process.env.ENGINE_FAKE_LOG,'HELPER '+this.address().port+'\\n')});setInterval(()=>{},1e6)`], { stdio: 'ignore', windowsHide: true })
    while (!/^SERVE /m.test(fs.readFileSync(process.env.ENGINE_FAKE_LOG, 'utf8')) || !/^HELPER /m.test(fs.readFileSync(process.env.ENGINE_FAKE_LOG, 'utf8'))) await sleep(50)
    say(`Serving on ${port}.`); return end()
  }
  if (text.includes('die')) { say('Starting.'); await sleep(200); process.exit(3) }
  if (text.includes('fail')) return out({ type: 'result', subtype: 'success', is_error: true, result: 'Usage limit reached' })
  // its usage limit used up, as the real one reports it: the limit, rejected, then the turn failing
  if (text.includes('spent')) { say('Starting.'); out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 3600, unifiedWindows: { five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'rejected' } } } }); return out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit" }) }
  if (text.includes('question')) {
    const input = { questions: [
      { question: 'Which colour do you prefer?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cool' }] },
      { question: 'Which sizes?', header: 'Sizes', multiSelect: true, options: [{ label: 'Small', description: '' }, { label: 'Large', description: '' }] }] }
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input }] } })
    out({ type: 'control_request', request_id: 'q-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input } })
    const a = await answered('q-1')
    const got = a.updatedInput?.answers ?? {}
    say(a.behavior === 'allow' ? `You chose ${Object.values(got).join(' and ')}.` : 'You did not answer.'); return end()
  }
  if (text.includes('ask')) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }] } })
    out({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' }, permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }], tool_use_id: 'toolu_1' } })
    const a = await answered('ask-1')
    await sleep(1500) // the command runs
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: a.behavior === 'allow' ? '12 passing' : 'denied', is_error: a.behavior !== 'allow' }] } })
    await sleep(300); say('Tests pass.'); return end()
  }
  if (text.includes('slow')) { say('Working on it.'); await new Promise((r) => { stop = r; setTimeout(r, 60_000) }); return end('interrupted') }
  say('Hello from '); say('the engine.'); end()
}

let turns = 0
async function codex(m) {
  if (m.id !== undefined && !m.method) return waiting.get(String(m.id))?.(m.result)
  const ok = (result) => out({ jsonrpc: '2.0', id: m.id, result }), p = m.params ?? {}
  const note = (method, params) => out({ jsonrpc: '2.0', method, params })
  const thread = { thread: { id: p.threadId ?? THREAD }, model: p.model ?? 'gpt-fake', reasoningEffort: 'medium', sandbox: { type: 'workspaceWrite' } }
  switch (m.method) {
    case 'initialize': return ok({ userAgent: 'codex-fake' })
    case 'model/list': return ok({ data: [{ model: 'gpt-fake', displayName: 'GPT Fake', description: 'For most work', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] }, { model: 'gpt-fake-2', displayName: 'GPT Fake 2', description: 'Faster', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }], nextCursor: null })
    case 'permissionProfile/list': return ok({ data: [{ id: ':read-only', allowed: true }, { id: ':workspace', allowed: true }], nextCursor: null })
    case 'thread/start': case 'thread/resume': return ok(thread)
    case 'turn/interrupt': ok({}); return stop()
    case 'turn/start': {
      const turn = { id: `turn-${++turns}` }, text = p.input.map((i) => i.text).join('')
      ok({ turn })
      note('turn/started', { threadId: THREAD, turn: { ...turn, status: 'inProgress' } })
      const say = (delta) => note('item/agentMessage/delta', { threadId: THREAD, turnId: turn.id, itemId: 'msg', delta })
      const end = (status = 'completed') => note('turn/completed', { threadId: THREAD, turn: { ...turn, status, error: null } })
      if (text.includes('die')) { say('Starting.'); await sleep(200); process.exit(3) }
      if (text.includes('ask')) {
        const item = { type: 'commandExecution', id: 'exec-1', command: 'pwsh -Command npm test', commandActions: [{ type: 'unknown', command: 'npm test' }] }
        note('item/started', { threadId: THREAD, turnId: turn.id, item: { ...item, status: 'inProgress' } })
        out({ jsonrpc: '2.0', id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: THREAD, turnId: turn.id, itemId: 'exec-1', ...item } })
        const a = await answered(0)
        await sleep(1500) // the command runs
        note('item/completed', { threadId: THREAD, turnId: turn.id, item: { ...item, status: 'completed', aggregatedOutput: a.decision === 'decline' ? '' : '12 passing\n', exitCode: a.decision === 'decline' ? 1 : 0 } })
        await sleep(300); say('Tests pass.'); return end()
      }
      if (text.includes('slow')) { say('Working on it.'); await new Promise((r) => { stop = r; setTimeout(r, 60_000) }); return end('interrupted') }
      say('Hello from '); say('the engine.'); return end()
    }
  }
}

readline.createInterface({ input: process.stdin }).on('line', (l) => { if (process.env.ENGINE_FAKE_LOG) fs.appendFileSync(process.env.ENGINE_FAKE_LOG, l + '\n'); let m; try { m = JSON.parse(l) } catch { return } (agent === 'codex' ? codex : claude)(m) })
