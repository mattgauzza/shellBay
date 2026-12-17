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
