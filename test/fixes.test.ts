import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EXE } from './client/ensure.ts'
import { alive, client, newHome, sleep, until } from './helpers.ts'

const ID = '11111111-2222-4333-8444-555555555555'
const STAY = `node -e "console.log('PID '+process.pid+' .');setInterval(()=>{},1000)"`

/** A stand-in for Claude that says how it was started. Its folder comes first on the path. */
function fakeClaude(home: string) {
  fs.writeFileSync(path.join(home, 'agent.mjs'), `console.log('ARGS ' + process.argv.slice(2).join(' ') + ' .'); setInterval(() => {}, 1000)`)
  fs.writeFileSync(path.join(home, 'claude.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
  return '.\\claude.cmd'
}

test('a session is there at once, before its program has started', async () => {
  const c = await client(newHome()), t = performance.now(), s = await c.ask('create', { command: STAY, cwd: process.cwd() })
  assert.ok(performance.now() - t < 80, 'it waited for the program')
  assert.ok(c.sessions.has(s.id))
  await c.ask('attach', { id: s.id, cols: 100, rows: 30 })
  await until('its output', () => c.has(s.id, /PID \d+ \./))
  await c.quit()
})

test('asking to reopen twice starts one program', async () => {
  const home = newHome(), c = await client(home), starts = () => fs.readFileSync(path.join(home, 'starts'), 'utf8').length
  const id = await c.start(`node -e "require('fs').appendFileSync('starts','x')"`, home)
  await until('it to end', () => c.sessions.get(id)!.status === 'ended')
  await Promise.all([c.ask('reopen', { id }), c.ask('reopen', { id }), c.ask('reopen', { id })])
  await until('it to run again', () => starts() > 1)
  await sleep(1500)
  assert.equal(starts(), 2)
  await c.quit()
})

test('closing a session while it is still starting ends it', async () => {
  const c = await client(newHome()), s = await c.ask('create', { command: STAY, cwd: process.cwd() })
  await c.ask('close', { id: s.id })
  await c.ask('attach', { id: s.id, cols: 100, rows: 30 })
  await until('its output', () => c.has(s.id, /PID \d+ \./))
  const pid = +/PID (\d+)/.exec(c.text.get(s.id)!)![1]
  assert.equal(c.sessions.get(s.id)!.open, false)
  await until('it to end', () => !alive(pid), 15_000)
  await c.quit()
})

test('an address with an impossible port is not offered', async () => {
  const c = await client(newHome()), id = await c.start(`node -e "console.log('http://localhost:99999/ and');setInterval(()=>{},1000)"`)
  await until('its output', () => c.has(id, '99999'))
  await sleep(300)
  assert.equal(c.sessions.get(id)!.url, null)
  await c.quit()
})

test('a keeper that cannot start ends, so the next one can', async () => {
  const home = newHome()
  fs.writeFileSync(path.join(home, 'hooks'), 'x'); fs.mkdirSync(path.join(home, 'sessions.json'))
  fs.mkdirSync(path.join(home, 'sessions.previous.json')); fs.mkdirSync(path.join(home, 'keeper.json'))
  const p = spawn(EXE, ['--keeper'], { env: { ...process.env, SHELLBAY_HOME: home }, stdio: 'ignore' })
  const code = await Promise.race([new Promise((r) => p.on('exit', r)), sleep(6000).then(() => 'still running')])
  if (code === 'still running') p.kill()
  assert.equal(code, 0)
})

test('a past chat can be continued, once', async () => {
  const home = newHome(), command = fakeClaude(home), c = await client(home)
  const s = await c.ask('create', { command, cwd: home, chatId: ID, title: 'Fix the cart' })
  await c.ask('attach', { id: s.id, cols: 200, rows: 30 })
  await until('its options', () => c.has(s.id, / \./))
  assert.ok(c.has(s.id, `--resume ${ID}`))
  assert.deepEqual([s.title, s.started], ['Fix the cart', true])
  assert.equal((await c.ask('create', { command, cwd: home, chatId: ID })).id, s.id)
  await assert.rejects(c.ask('create', { command, cwd: home, chatId: 'x; calc' }), /chat/i)
  await c.quit()
})

test('a chat open in another terminal is only taken over when asked, and a reused process number does not count', async () => {
  const home = newHome(), config = path.join(home, 'config'), command = fakeClaude(home)
  fs.mkdirSync(path.join(config, 'sessions'), { recursive: true })
  process.env.CLAUDE_CONFIG_DIR = config
  try {
    const c = await client(home), other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }), file = path.join(config, 'sessions', `${other.pid}.json`)
    const started = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${other.pid}).StartTime.ToFileTimeUtc()`], { encoding: 'utf8' }).trim()
    const say = (more: object) => fs.writeFileSync(file, JSON.stringify({ pid: other.pid, sessionId: ID, procStart: started, status: 'idle', ...more }))
    const go = (more = {}) => c.ask('create', { command, cwd: home, chatId: ID, ...more })
    say({})
    await assert.rejects(go(), (e: any) => e.code === 'open-elsewhere')
    say({ status: 'busy' })
    const asked = performance.now()
    await assert.rejects(go())
    const took = performance.now() - asked
    assert.ok(took < 100, `the answer took ${Math.round(took)} ms`)
    await assert.rejects(go({ take: true }), (e: any) => e.code === 'busy-elsewhere')
    assert.ok(alive(other.pid!))
    say({})
    await go({ take: true })
    await until('the other one to end', () => !alive(other.pid!))
    await c.quit()
    const again = await client(newHome()), third = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
    fs.writeFileSync(file, JSON.stringify({ pid: third.pid, sessionId: ID, procStart: String(BigInt(started) - 36_000_000_000n), status: 'idle' }))
    await again.ask('create', { command: path.join(home, 'claude.cmd'), cwd: home, chatId: ID })
    assert.ok(alive(third.pid!))
    third.kill()
    await again.quit()
  } finally { delete process.env.CLAUDE_CONFIG_DIR }
})

test('what is typed before the program has started reaches it', async () => {
  const c = await client(newHome())
  try {
    const { id } = await c.ask('create', { command: '$x = Read-Host; "got <$x>"', cwd: os.tmpdir() })
    c.peer.send({ t: 'write', id, data: 'early\r' })
    await c.ask('attach', { id, cols: 100, rows: 30 })
    await until('it to arrive', () => c.has(id, 'got <early>'))
  } finally { await c.quit() }
})
