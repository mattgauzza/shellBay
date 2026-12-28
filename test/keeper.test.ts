import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { alive, client, newHome, sleep, until } from './helpers.ts'

const STAY = `node -e "console.log('PID '+process.pid+' .');setInterval(()=>{},1000)"`
const keeperPid = (home: string) => JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid as number
async function running(c: Awaited<ReturnType<typeof client>>, command = STAY) {
  const id = await c.start(command)
  await until('the command', () => c.has(id, /PID \d+ \./))
  return { id, pid: +/PID (\d+)/.exec(c.text.get(id)!)![1] }
}

test('a session outlives the app, even when Windows ends the app and its children', async () => {
  const home = newHome(), file = path.join(home, 'app.mjs')
  fs.writeFileSync(file, `import { client } from ${JSON.stringify(new URL('./helpers.ts', import.meta.url).href)}
    const c = await client(${JSON.stringify(home)}); await c.start(${JSON.stringify(STAY)}); console.log('up'); setInterval(() => {}, 1000)`)
  const app = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((r) => app.stdout.on('data', (d) => String(d).includes('up') && r(0)))
  await sleep(1500)
  execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
  const c = await client(home), [s] = [...c.sessions.values()]
  assert.equal(s.status, 'running')
  await c.ask('attach', { id: s.id, cols: 100, rows: 30 })
  await until('the earlier output', () => c.has(s.id, /PID \d+ \./))
  assert.ok(alive(+/PID (\d+)/.exec(c.text.get(s.id)!)![1]))
  await c.quit()
})

test('closing can be undone for 10 seconds, then the session ends and is listed as closed', async () => {
  const c = await client(newHome()), { id, pid } = await running(c)
  await c.ask('close', { id })
  assert.equal(c.sessions.get(id)!.open, false)
  await sleep(1000)
  await c.ask('undo', { id })
  assert.equal(c.sessions.get(id)!.open, true)
  assert.equal(c.sessions.get(id)!.status, 'running')
  await sleep(10_000)
  assert.ok(alive(pid))
  await c.ask('close', { id })
  await until('it to end', () => !alive(pid), 15_000)
  assert.equal(c.sessions.get(id)!.open, false)
  await c.quit()
})

test('a killed keeper offers its sessions again, and they can be reopened', async () => {
  const home = newHome(), first = await client(home), { id } = await running(first)
  process.kill(keeperPid(home))
  await new Promise<void>((r) => first.peer.onClose(r))
  const c = await client(home), s = c.sessions.get(id)!
  assert.deepEqual([s.status, s.interrupted, s.open], ['ended', true, true])
  await c.ask('reopen', { id })
  await c.ask('attach', { id, cols: 100, rows: 30 })
  await until('it to run again', () => c.has(id, /PID \d+ \./))
  assert.deepEqual([c.sessions.get(id)!.status, c.sessions.get(id)!.interrupted], ['running', false])
  await c.quit()
})

test('names, order and seen are kept', async () => {
  const home = newHome(), c = await client(home)
  const a = await c.start(STAY), b = await c.start(STAY)
  await c.ask('rename', { id: a, title: 'Shop\x1b]0;x\x07 server' })
  await c.ask('move', { id: b, before: a })
  assert.equal(c.sessions.get(a)!.title, 'Shop server')
  assert.ok(c.sessions.get(b)!.order < c.sessions.get(a)!.order)
  await c.quit()
  const again = await client(home)
  assert.equal(again.sessions.get(a)!.title, 'Shop server')
  assert.ok(again.sessions.get(b)!.order < again.sessions.get(a)!.order)
  await again.ask('forget', { id: a })
  assert.ok(!again.sessions.has(a))
  await again.quit()
})

test('a command that ends stays in the list with its exit code, and a dev server shows its address', async () => {
  const c = await client(newHome())
  const bad = await c.start('node -e "process.exit(3)"')
  await until('it to end', () => c.sessions.get(bad)!.status === 'ended')
  assert.deepEqual([c.sessions.get(bad)!.exitCode, c.sessions.get(bad)!.open], [3, true])
  const dev = await c.start(`node -e "process.stdout.write('Local: http://localhost:\\x1b[1m5173\\x1b[22m/\\n');setInterval(()=>{},1000)"`)
  await until('the address', () => c.sessions.get(dev)!.url)
  assert.equal(c.sessions.get(dev)!.url, 'http://localhost:5173/')
  await c.quit()
})

test('bad requests get an answer and break nothing', async () => {
  const c = await client(newHome())
  await assert.rejects(c.ask('create', { command: 'node -v', cwd: 'Z:\\not\\here' }), /folder/i)
  await assert.rejects(c.ask('close', { id: 'nope' }), /no longer/i)
  await assert.rejects(c.ask('dance'), /not know/i)
  const id = await c.start('claude-not-installed --dangerously-skip-permissions')
  await until('it to end', () => c.sessions.get(id)!.status === 'ended')
  c.peer.send({ t: 'write', id, data: 5 }); c.peer.send({ t: 'resize', id, cols: 'x' })
  assert.equal((await c.ask('rename', { id, title: 'ok' })).title, 'ok')
  await c.quit()
})

test('quitting ends every session and the keeper', async () => {
  const home = newHome(), c = await client(home), { pid } = await running(c), keeper = keeperPid(home)
  await c.quit()
  await until('everything to end', () => !alive(pid) && !alive(keeper))
})

test('what a failed command printed can still be read after it ends', async () => {
  const c = await client(newHome())
  const id = await c.start(`node -e "console.error('the reason it failed');process.exit(1)"`)
  await until('it to end', () => c.sessions.get(id)!.status === 'ended')
  c.text.clear()
  await c.ask('attach', { id, cols: 100, rows: 30 })
  await until('its output', () => c.has(id, 'the reason it failed'))
  await c.quit()
})

test('a plain shell is announced and saved as soon as it starts', async () => {
  const home = newHome(), c = await client(home)
  const s = await c.ask('create', { command: '', cwd: home })
  await until('the announcement', () => c.sessions.has(s.id), 3000)
  await until('it to be saved', () => fs.existsSync(path.join(home, 'sessions.json')) && fs.readFileSync(path.join(home, 'sessions.json'), 'utf8').includes(s.id), 500)
  await c.quit()
})

test('what an agent reports about itself reaches the session, and its answer clears it', async () => {
  const home = newHome(), c = await client(home)
  fs.writeFileSync(path.join(home, 'agent.mjs'), `import fs from 'node:fs'
    const { hooks } = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--settings') + 1], 'utf8')), chat = process.argv[process.argv.indexOf('--session-id') + 1]
    const tell = (e, m) => { const h = hooks[e][0].hooks[0]; return fetch(h.url, { method: 'POST', headers: { ...h.headers, 'content-type': 'application/json' }, body: JSON.stringify({ hook_event_name: e, session_id: chat, ...m }) }) }
    await tell('UserPromptSubmit', { prompt: 'Fix the cart total' })
    await tell('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 't1' })
    console.log('\\n  1. Yes\\n  2. No')
    process.stdin.setRawMode(true)
    process.stdin.once('data', async () => { console.log('\\x1b[2J\\x1b[Hok'); await tell('Stop', { last_assistant_message: 'All done.' }) })`)
  fs.writeFileSync(path.join(home, 'claude.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
  const id = await c.start(`& "${path.join(home, 'claude.cmd')}"`, home), now = () => c.sessions.get(id)!
  await until('it to need you', () => now().status === 'needs-you')
  assert.match(now().note, /npm test/)
  assert.equal(now().title, 'Fix the cart total')
  assert.ok(now().started && now().chatId)
  await until('the question', () => c.has(id, '2. No'))
  c.peer.send({ t: 'write', id, data: '\r' })
  await until('it to be done', () => now().status === 'done')
  await c.ask('seen', { id })
  assert.equal(now().status, 'idle')
  await c.quit()
})

test('Esc at a Copilot question ends its turn, though Copilot reports nothing', async () => {
  const home = newHome(), c = await client(home)
  fs.writeFileSync(path.join(home, 'agent.mjs'), `import fs from 'node:fs'; import { execFileSync } from 'node:child_process'
    const { hooks } = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--plugin-dir') + 1] + '/hooks.json', 'utf8'))
    const tell = (e, m) => execFileSync('powershell', ['-NoProfile', '-Command', hooks[e][0].powershell], { input: JSON.stringify(m) })
    tell('userPromptSubmitted', { prompt: 'Make a file' })
    console.log('\\n  1. Yes\\n  2. No')
    tell('notification', { notification_type: 'permission_prompt', message: 'Create file: a.txt' })
    process.stdin.setRawMode(true)
    process.stdin.on('data', () => console.log('\\x1b[2J\\x1b[Hstopped'))`)
  fs.writeFileSync(path.join(home, 'copilot.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
  const id = await c.start('.\\copilot.cmd', home), now = () => c.sessions.get(id)!
  await until('it to need you', () => now().status === 'needs-you')
  await sleep(700)
  c.peer.send({ t: 'write', id, data: '\x1b' })
  await until('it to be idle', () => now().status === 'idle', 5000)
  await c.quit()
})

test('an agent that asks to trust the folder before it starts needs you', async () => {
  const home = newHome(), c = await client(home)
  fs.writeFileSync(path.join(home, 'agent.mjs'), `console.log('Quick safety check: Is this a project you created or one you trust?\\n > No, exit\\n   Yes, I trust this folder')
    process.stdin.setRawMode(true); process.stdin.on('data', () => console.log('\\x1b[2J\\x1b[HWelcome'))`)
  fs.writeFileSync(path.join(home, 'claude.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
  const id = await c.start('.\\claude.cmd', home), now = () => c.sessions.get(id)!
  await until('it to need you', () => now().status === 'needs-you')
  assert.match(now().note, /trust this folder/)
  c.peer.send({ t: 'write', id, data: '\r' })
  await until('it to be idle', () => now().status === 'idle', 5000)
  await c.quit()
})

test('Copilot goes on by itself when its limit resets, unless the person types or turns it off', async () => {
  process.env.SHELLBAY_LIMIT_ENDS = '2500'
  const home = newHome(), c = await client(home), told = path.join(home, 'told.txt')
  fs.writeFileSync(path.join(home, 'agent.mjs'), `import fs from 'node:fs'; import { execFileSync } from 'node:child_process'
    const { hooks } = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--plugin-dir') + 1] + '/hooks.json', 'utf8'))
    const tell = (e, m) => execFileSync('powershell', ['-NoProfile', '-Command', hooks[e][0].powershell], { input: JSON.stringify(m) })
    tell('userPromptSubmitted', { prompt: 'Make a file' })
    tell('errorOccurred', { error: { message: "You've hit your rate limit. Please wait for your limit to reset in 1 hour 40 minutes." } })
    process.stdin.setRawMode(true); process.stdin.setEncoding('utf8')
    process.stdin.on('data', (d) => { fs.appendFileSync(${JSON.stringify(told)}, JSON.stringify(d) + '\\n'); process.stdout.write(d.replace(/\\x1b\\[20[01]~/g, '').replace('\\r', '\\r\\n')) })`)
  fs.writeFileSync(path.join(home, 'copilot.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
  const heard = () => (fs.existsSync(told) ? fs.readFileSync(told, 'utf8') : '')
  const stopped = async () => { const id = await c.start('.\\copilot.cmd', home); await until('the limit', () => c.sessions.get(id)!.status === 'needs-you'); return id }
  assert.deepEqual(await c.ask('resumes', { agent: 'copilot', on: false }), { copilot: false })
  const off = await stopped()
  await sleep(300)
  assert.ok(!c.sessions.get(off)!.resumesAt, 'it was turned off')
  await assert.rejects(c.ask('resumes', { agent: 'shell', on: true }))
  assert.deepEqual(await c.ask('resumes', { agent: 'copilot', on: true }), { copilot: true })
  const id = await stopped()
  await until('the time it goes on', () => c.sessions.get(id)!.resumesAt)
  await until('it to be asked', () => /Continue where you stopped/.test(heard()) && /"\\r"/.test(heard()))
  await until('the wait to be over', () => !c.sessions.get(id)!.resumesAt)
  fs.rmSync(told)
  const mine = await stopped()
  await until('the time it goes on', () => c.sessions.get(mine)!.resumesAt)
  c.peer.send({ t: 'write', id: mine, data: '\x1b[I' })
  await sleep(200)
  assert.ok(c.sessions.get(mine)!.resumesAt, 'looking at it is not typing')
  c.peer.send({ t: 'write', id: mine, data: 'x' })
  await until('it to wait for the person', () => !c.sessions.get(mine)!.resumesAt)
  await sleep(3500)
  assert.doesNotMatch(heard(), /Continue/)
  await c.ask('leave', { id: mine })
  await c.quit()
  delete process.env.SHELLBAY_LIMIT_ENDS
})

// Claude and Codex as engines, played by test/engine-fake.mjs
async function engine(agent: 'claude' | 'codex', prompt?: string, env: Record<string, string> = {}) {
  const home = newHome(), fake = path.join(import.meta.dirname, 'engine-fake.mjs'), file = path.join(home, `${agent}.cmd`)
  fs.writeFileSync(file, `@set "ENGINE_FAKE_LOG=${path.join(home, 'engine.log')}"\r\n@node "${fake}" ${agent} %*\r\n`)
  const set = { SHELLBAY_ENGINE: '1', ...env } // the keeper this starts runs chats as engines
  const was = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]))
  Object.assign(process.env, set)
  const events: any[] = [], c = await client(home, (m) => { if (m.t === 'engine') events.push({ ...m.e, n: m.n }) })
  for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  const s = await c.ask('create', { command: `& "${file}"`, cwd: home, ...(prompt && { prompt }) })
  const now = () => c.sessions.get(s.id)!
  await until('it to start', () => events.some((e) => e.k === 'now'))
  const told = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8') } catch { return '' } }
  return { home, c, id: s.id as string, now, events, told, say: (text: string) => c.ask('say', { id: s.id, text }) }
}

test('an engine session answers, and a window that comes later catches up', async () => {
  const { home, c, id, now, say } = await engine('claude')
  assert.equal(now().engine, true)
  await say('hello')
  await until('it to be done', () => now().status === 'done')
  assert.equal(now().asked, 'hello')
  assert.equal(now().note, 'Hello from the engine.', 'its last words, though its limits came after them')
  const later = await client(home), { engine: backlog } = await later.ask('attach', { id })
  assert.ok(backlog.some((e: any) => e.k === 'text' && e.d === 'Hello from the engine.'), 'its reply, in one piece')
  assert.ok(backlog.some((e: any) => e.k === 'turnEnd') && backlog.some((e: any) => e.k === 'choices'))
  await c.quit()
})

test('an engine that dies mid-turn ends the session with a note', async () => {
  const { c, now, say } = await engine('claude')
  await say('die')
  await until('it to end', () => now().status === 'ended')
  assert.match(now().note, /stopped \(code 3\)/)
  await sleep(2000)
  assert.equal(now().status, 'ended', 'nothing says it still works')
  await c.quit()
})

test('an engine forgotten while it starts does not stay running', async () => {
  const home = newHome(), fake = path.join(import.meta.dirname, 'engine-fake.mjs'), file = path.join(home, 'claude.cmd'), log = path.join(home, 'engine.log')
  fs.writeFileSync(file, `@set "ENGINE_FAKE_LOG=${log}"\r\n@node "${fake}" claude %*\r\n`)
  const was = process.env.SHELLBAY_ENGINE
  process.env.SHELLBAY_ENGINE = '1'
  const c = await client(home)
  if (was === undefined) delete process.env.SHELLBAY_ENGINE; else process.env.SHELLBAY_ENGINE = was
  const s = await c.ask('create', { command: `& "${file}"`, cwd: home })
  await c.ask('forget', { id: s.id })
  // the engine itself, not its --help
  const pid = await until('it to start anyway', () => { const l = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : [], i = l.findIndex((x) => x.startsWith('ARGS') && x.includes(' -p ')); return i >= 0 && l[i + 1]?.startsWith('PID') ? Number(l[i + 1].slice(4)) : 0 }, 20000)
  await until('it to be ended', () => !alive(pid), 10000)
  await c.quit()
})

test('an engine that ends quietly mid-turn says what it printed last', async () => {
  const { c, now, say } = await engine('claude')
  await say('quit')
  await until('it to end', () => now().status === 'ended')
  assert.match(now().note, /It stopped: Error: the account has no credit left/)
  assert.equal(now().failed, true)
  await c.quit()
})

test('an approval waits for an answer and goes on after it', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const { c, id, now, events, say } = await engine(agent)
    await say('ask')
    await until(`${agent} to need you`, () => now().status === 'needs-you')
    assert.match(now().note, /npm test/)
    const ask = events.find((e) => e.k === 'ask')
    assert.equal(ask.tool, 'Bash')
    await c.ask('answer', { id, ask: ask.ask, allow: 'once' })
    assert.equal(now().status, 'working')
    await until(`${agent} to be done`, () => now().status === 'done')
    assert.ok(events.some((e) => e.k === 'stepEnd' && /12 passing/.test(e.out)))
    await c.quit()
  }
})

test('codex keeps its thread as the chat', async () => {
  const { c, now, say } = await engine('codex')
  await until('its thread', () => now().chatId === '01a29e12-2853-7332-a3e9-ca59478a6ca3')
  await say('hello')
  await until('it to be done', () => now().status === 'done')
  assert.equal(now().started, true)
  await c.quit()
})

test('a chat moves to the terminal and back with the same chat id', async () => {
  const { c, id, now, told, events, say } = await engine('claude')
  await say('hello')
  await until('it to be done', () => now().status === 'done')
  const chat = now().chatId!, first = await c.ask('process', { id })
  await say('slow')
  await until('it to work', () => now().status === 'working')
  await assert.rejects(c.ask('mode', { id, engine: false }), /Stop it first, or wait until it is done/)
  await c.ask('stop', { id })
  await until('it to stop', () => now().status !== 'working')

  await c.ask('mode', { id, engine: false })
  assert.equal(now().engine, false)
  await until('the terminal', () => told().split('\n').some((l) => l.startsWith('ARGS') && l.includes(`--resume ${chat}`) && !l.includes('--input-format')))
  await until('the engine gone', () => !alive(first))
  const second = await until('the terminal process', () => c.ask('process', { id }))

  const before = Math.max(...events.map((e) => e.n ?? 0))
  await c.ask('mode', { id, engine: true })
  assert.equal(now().engine, true)
  await until('the engine again', () => told().split('\n').filter((l) => l.startsWith('ARGS') && l.includes(`--resume ${chat}`) && l.includes('--input-format')).length === 1)
  await until('the terminal gone', () => !alive(second))
  assert.equal(now().chatId, chat)
  // a window that saw the first engine still takes what the second one says
  await say('hello')
  await until('it to be done again', () => now().status === 'done')
  assert.ok(events.filter((e) => e.k === 'turnEnd').at(-1).n > before, 'its events count on from the first engine')
  await c.quit()
})

test('a chat started with a prompt can be continued', async () => {
  const { c, now } = await engine('claude', 'hello')
  await until('it to be done', () => now().status === 'done')
  assert.equal(now().started, true)
  assert.equal(now().asked, 'hello')
  await c.quit()
})

test('a closed engine chat keeps still, and undo shows what it did meanwhile', async () => {
  const { c, id, now, events, say } = await engine('claude')
  await say('ask')
  await until('it to need you', () => now().status === 'needs-you')
  await c.ask('close', { id })
  await c.ask('answer', { id, ask: events.find((e) => e.k === 'ask').ask, allow: 'once' })
  await until('the turn to end', () => events.some((e) => e.k === 'turnEnd'))
  assert.equal(now().status, 'ended', 'closed, it does not change')
  await c.ask('undo', { id })
  assert.equal(now().status, 'done')
  await c.quit()
})

// sessions that only sit there are put to sleep after a while, which SHELLBAY_SLEEP_MS makes short here
const SOON = { SHELLBAY_SLEEP_MS: '1500' }
const served = (told: () => string) => { const m = /SERVE (\d+) (\d+)/.exec(told())!; return { port: +m[1], pid: +m[2] } }
/** The engines it started, not the quick looks at what the agent takes. */
const pids = (told: () => string) => [...told().matchAll(/^ARGS .*--input-format.*\nPID (\d+)/gm)].map((m) => +m[1])

test('an idle engine chat goes to sleep, and the server it started is kept to bring back', async () => {
  const { home, c, now, say, told } = await engine('claude', undefined, SOON)
  await say('serve')
  await until('it to be done', () => now().status === 'done')
  const server = served(told), agent = pids(told).at(-1)!
  assert.ok(alive(server.pid), 'its server runs'); assert.ok(alive(agent), `its agent runs: ${told()}`)
  await until('it to sleep', () => now().status === 'asleep', 15_000)
  await until('its programs to end', () => !alive(server.pid) && !alive(agent))
  assert.equal(now().open, true, 'still in the list')
  assert.equal(now().failed, false)
  const [kept] = now().slept!
  assert.deepEqual(kept.ports, [server.port])
  // Windows can give one folder its short name or its long one
  const long = (f: string) => fs.realpathSync.native(f).toLowerCase()
  assert.equal(long(kept.folder), long(home))
  assert.match(kept.command, /server\.js/)
  assert.ok(!fs.readFileSync(path.join(home, 'sessions.json'), 'utf8').includes('FAKE_NEEDS'), 'what it was given is not written down where it can be read')
  assert.ok(!fs.readdirSync(path.join(home, 'slept')).some((f) => fs.readFileSync(path.join(home, 'slept', f), 'latin1').includes('FAKE_NEEDS')), 'it is kept locked')
  assert.equal(now().slept!.length, 1, `a helper the agent keeps for itself is not something to bring back: ${JSON.stringify(now().slept)}`)
  await c.quit()
})

test('a chat shown in a window stays awake, and so does one whose server is in use', async () => {
  const { c, id, now, say } = await engine('claude', undefined, SOON)
  await c.ask('showing', { ids: [id] })
  await say('hello')
  await until('it to be done', () => now().status === 'done')
  await sleep(4000)
  assert.equal(now().status, 'done', 'shown in a window')
  const other = await engine('claude', undefined, SOON)
  await other.say('serve')
  await until('it to be done', () => other.now().status === 'done')
  const { port } = served(other.told), net = await import('node:net')
  const held = net.connect(port, '127.0.0.1')
  await sleep(4000)
  assert.notEqual(other.now().status, 'asleep', 'something is connected to its server')
  held.destroy()
  await until('it to sleep once nothing uses it', () => other.now().status === 'asleep', 15_000)
  await c.ask('showing', { ids: [] })
  await until('the first to sleep once no window shows it', () => now().status === 'asleep', 15_000)
  await other.c.quit()
  await c.quit()
})

const answers = async (port: number) => { try { return await (await fetch(`http://127.0.0.1:${port}/`)).text() } catch { return '' } }
async function asleep() {
  const e = await engine('claude', undefined, SOON)
  await e.say('serve')
  await until('it to be done', () => e.now().status === 'done')
  const server = served(e.told), chat = e.now().chatId
  await until('it to sleep', () => e.now().status === 'asleep', 15_000)
  await until('its server to end', () => !alive(server.pid))
  return { ...e, server, chat }
}

test('a sleeping chat wakes on the same chat when a window shows it, with its server back', async () => {
  const { c, id, now, say, told, server, chat } = await asleep()
  const before = pids(told).length
  await c.ask('showing', { ids: [id] })
  await until('it to wake', () => now().status !== 'asleep')
  await until('its server to answer again', async () => (await answers(server.port)) === 'up')
  await until('its agent to start again', () => pids(told).length === before + 1)
  assert.match(told().split('\n').filter((l) => l.startsWith('ARGS') && l.includes('--input-format')).at(-1)!, new RegExp(`--resume ${chat}`))
  assert.deepEqual(now().slept, [])
  await say('hello')
  await until('it to answer', () => now().status === 'done' && now().note === 'Hello from the engine.')
  await c.quit()
})

test('a message to a sleeping chat wakes it once, and a server that cannot come back is said', async () => {
  const { home, c, id, now, told, server } = await asleep()
  const notes: string[] = [], watching = await client(home, (m) => { if (m.t === 'session' && m.session.id === id) notes.push(m.session.note) })
  const net = await import('node:net'), taken = net.createServer().listen(server.port, '127.0.0.1')
  await new Promise((r) => taken.once('listening', r))
  const before = pids(told).length
  await Promise.all([c.ask('showing', { ids: [id] }), c.ask('say', { id, text: 'hello' })])
  await until('it to answer', () => now().status === 'done')
  assert.equal(pids(told).length, before + 1, 'one agent')
  assert.equal(told().split('\n').filter((l) => l.includes('"content":"hello"')).length, 1, 'the message once')
  assert.ok(notes.some((n) => n.includes(`port ${server.port} is in use`)), notes.join(' | '))
  taken.close()
  watching.peer.close()
  await c.quit()
})

test('a sleeping chat is still asleep after the keeper starts again, and wakes as it was', async () => {
  const { home, c, id, server } = await asleep()
  // it writes its list down a moment after the change, and only what is written down outlives it
  const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find((s: { id: string }) => s.id === id)?.status } catch { return undefined } }
  await until('it to be written down asleep', () => saved() === 'asleep')
  process.kill(keeperPid(home))
  await new Promise<void>((r) => c.peer.onClose(r))
  const was = process.env.SHELLBAY_ENGINE
  process.env.SHELLBAY_ENGINE = '1'
  const again = await client(home)
  if (was === undefined) delete process.env.SHELLBAY_ENGINE; else process.env.SHELLBAY_ENGINE = was
  assert.equal(again.sessions.get(id)!.status, 'asleep')
  assert.equal(again.sessions.get(id)!.slept!.length, 1)
  await again.ask('showing', { ids: [id] })
  await until('its server to answer again', async () => (await answers(server.port)) === 'up')
  await again.quit()
})

test('a chat in its terminal sleeps and wakes in its terminal, on the same chat', async () => {
  const { c, id, now, told, say } = await engine('claude', undefined, { SHELLBAY_SLEEP_MS: '2500' })
  await c.ask('showing', { ids: [id] })
  await say('hello')
  await until('it to be done', () => now().status === 'done')
  const chat = now().chatId!
  await c.ask('mode', { id, engine: false })
  const terminal = await until('the terminal process', () => c.ask('process', { id }))
  await c.ask('showing', { ids: [] })
  await until('it to sleep', () => now().status === 'asleep', 15_000)
  await until('its terminal to end', () => !alive(terminal))
  assert.equal(now().engine, false)
  const runs = () => told().split('\n').filter((l) => l.startsWith('ARGS') && l.includes(`--resume ${chat}`) && !l.includes('--input-format')).length
  const before = runs()
  await c.ask('showing', { ids: [id] })
  await until('its terminal to start again on the same chat', () => runs() === before + 1)
  await until('it to be awake', () => !['asleep', 'ended'].includes(now().status))
  await c.quit()
})

test('after waking, a chat waits the whole time again before it sleeps', async () => {
  const { c, id, now, say } = await asleep()
  await c.ask('showing', { ids: [id] })
  await until('it to wake', () => now().status !== 'asleep')
  await c.ask('showing', { ids: [] })
  await say('pause') // a turn longer than the time it sleeps after
  await until('it to answer', () => now().status === 'done' && now().note === 'Hello from the engine.', 30_000)
  await sleep(800)
  assert.notEqual(now().status, 'asleep', 'it has only just finished')
  await until('it to sleep again in its time', () => now().status === 'asleep', 15_000)
  await c.quit()
})

test('closing a chat that woke ends the servers it brought back', async () => {
  const { c, id, now, server } = await asleep()
  await c.ask('showing', { ids: [id] })
  await until('its server to answer again', async () => (await answers(server.port)) === 'up')
  await c.ask('close', { id })
  await until('the server to end once the close is final', async () => (await answers(server.port)) === '', 25_000)
  assert.equal(now().status, 'ended')
  await c.quit()
})

test('a server that stops right after it starts again is said', async () => {
  const { home, c, id, now } = await asleep()
  fs.writeFileSync(path.join(home, 'refuse'), '')
  const notes: string[] = [], watching = await client(home, (m) => { if (m.t === 'session' && m.session.id === id) notes.push(m.session.note) })
  await c.ask('showing', { ids: [id] })
  await until('it to say so', () => notes.some((n) => /stopped right after it started/.test(n)), 20_000)
  watching.peer.close()
  await c.quit()
})

test('a sleeping chat closed and opened again, or moved to its terminal, brings its server back', async () => {
  const { c, id, now, server } = await asleep()
  assert.match(now().note, /Serving on/, 'it still says what it said last')
  await c.ask('close', { id })
  await until('it closed', () => now().open === false)
  await c.ask('reopen', { id })
  await until('its server to answer again', async () => (await answers(server.port)) === 'up')
  await c.quit()
  const other = await asleep()
  await other.c.ask('mode', { id: other.id, engine: false })
  await until('its server to answer again in its terminal', async () => (await answers(other.server.port)) === 'up')
  assert.equal(other.now().engine, false)
  await other.c.quit()
})

test('waking does not show a chat as interrupted, even for a moment', async () => {
  const { home, c, id, now, server } = await asleep()
  const seen: boolean[] = [], watching = await client(home, (m) => { if (m.t === 'session' && m.session.id === id) seen.push(m.session.interrupted) })
  await c.ask('showing', { ids: [id] })
  await until('its server to answer again', async () => (await answers(server.port)) === 'up')
  await until('it to be awake', () => now().status !== 'asleep')
  assert.ok(seen.length > 0 && !seen.includes(true), JSON.stringify(seen))
  watching.peer.close()
  await c.quit()
})

test('an engine chat that hits its usage limit goes on by itself when the limit ends, unless its agent is set not to', async () => {
  const { c, now, say, told, home } = await engine('claude', undefined, { SHELLBAY_LIMIT_ENDS: '1500' })
  await say('spent')
  await until('it to say when it goes on', () => !!now().resumesAt)
  await until('it to go on', () => told().includes('SAID "The usage limit is over. Continue where you stopped."'), 15_000)
  await until('it to be done again', () => now().status === 'done' && !now().resumesAt)
  // set not to, it waits for the person
  await c.ask('resumes', { agent: 'claude', on: false })
  await say('spent')
  await until('the turn to end', () => now().status === 'done' && now().failed)
  await sleep(2500)
  assert.ok(!now().resumesAt, 'no time to go on')
  assert.equal(told().split('SAID "The usage limit is over').length - 1, 1, 'it went on only the first time')
  assert.ok(fs.existsSync(path.join(home, 'resume.json')))
  await c.quit()
})
