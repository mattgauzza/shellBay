// What an outside review found.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { connect } from './client/wire.ts'
import { alive, client, newHome, sleep, until } from './helpers.ts'

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
const STAY = `node -e "setInterval(()=>{},1000)"`

test('a program Windows refuses to start says so, and shellBay can still quit', async () => {
  const home = newHome(), c = await client(home)
  const deep = path.join(home, ...Array(6).fill('a'.repeat(50)))
  fs.mkdirSync(deep, { recursive: true })
  const s = await c.ask('create', { command: STAY, cwd: deep })
  await until('it to say so', () => c.sessions.get(s.id)!.status === 'ended', 8000)
  assert.match(c.sessions.get(s.id)!.note, /could not be started/)
  const ok = await c.start('node -e "console.log(6*7)"', home)
  await until('another one to run', () => c.has(ok, '42'))
  const quit = await Promise.race([c.quit().then(() => true), sleep(8000)])
  assert.ok(quit, 'it did not quit')
})

test('continuing a chat does not send the first request again', async () => {
  const home = newHome(), c = await client(home)
  fs.writeFileSync(path.join(home, 'agent.mjs'), `console.log('ARGS ' + JSON.stringify(process.argv.slice(2)) + ' .'); setInterval(() => {}, 1000)`)
  fs.writeFileSync(path.join(home, 'claude.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
  const s = await c.ask('create', { command: '.\\claude.cmd --model haiku "delete the old logs"', cwd: home, chatId: id(1) })
  await c.ask('attach', { id: s.id, cols: 300, rows: 30 })
  await until('its options', () => c.has(s.id, /ARGS .* \./))
  assert.ok(!c.has(s.id, 'delete the old'), c.text.get(s.id))
  assert.ok(c.has(s.id, '"--model","haiku"') && c.has(s.id, id(1)))
  await c.quit()
})

test('a network folder that does not answer holds up nothing else', async () => {
  const c = await client(newHome()), t = performance.now()
  const far = c.ask('create', { command: STAY, cwd: '\\\\192.0.2.1\\share\\x' }).then(() => 'made', (e) => e.code)
  await sleep(100)
  await c.ask('process', { id: 'x' })
  assert.ok(performance.now() - t < 1500, `it waited ${Math.round(performance.now() - t)} ms`)
  assert.equal(await far, 'no-folder')
  await c.quit()
})

// Run it with "npm run test:seen".
test('closing a session leaves a window opened from it', { skip: !process.env.SEEN && 'opens a window' }, async () => {
  const home = newHome(), c = await client(home), note = path.join(home, 'pid')
  const s = await c.start(`$p = Start-Process charmap.exe -WindowStyle Minimized -PassThru; Set-Content '${note}' $p.Id; ping -n 60 127.0.0.1`, home)
  const pid = +(await until('the window', () => fs.existsSync(note) && fs.readFileSync(note, 'utf8').trim()))
  try {
    await sleep(1500)
    const program = await c.ask('process', { id: s })
    await c.ask('forget', { id: s })
    await until('the session to end', () => !alive(program), 15_000)
    await sleep(1500)
    assert.ok(alive(pid), 'the window was ended')
  } finally { if (alive(pid)) process.kill(pid); await c.quit() }
})

test('a list that cannot be read for a moment does not cost what commands printed', async () => {
  const home = newHome(), kept = path.join(home, 'screens', `${id(1)}.zst`)
  fs.mkdirSync(path.dirname(kept)); fs.writeFileSync(kept, 'x')
  for (const f of ['sessions.json', 'sessions.previous.json']) fs.writeFileSync(path.join(home, f), '{ broken')
  fs.writeFileSync(path.join(home, 'tunnels.json'), '[ broken')
  const c = await client(home)
  assert.ok(fs.existsSync(kept), 'it was removed')
  await c.ask('save-tunnel', { host: 'nowhere.invalid', port: 45871, to: '80' })
  assert.ok(fs.readdirSync(home).some((f) => f.startsWith('tunnels.damaged-')), 'the damaged list was written over')
  await c.quit()
})

/** A history of its own, with one chat in it. */
async function history() {
  const home = newHome()
  Object.assign(process.env, { SHELLBAY_HISTORY: '1', CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const file = path.join(home, 'c', 'projects', 'a', `${id(1)}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const say = (text: string) => fs.appendFileSync(file, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), cwd: home, entrypoint: 'cli', message: { content: text } }) + '\n')
  say('zebra')
  const join = async () => {
    const peer = await until('the history', () => connect(home, 'history').catch(() => null), 30_000), waiting = new Map<number, (m: any) => void>()
    let n = 0
    peer.onMessage((m) => waiting.get(m.re)?.(m))
    return (t: string, o: object = {}) => new Promise<any>((done, fail) => { waiting.set(++n, (m) => (m.error ? fail(new Error(m.error)) : done(m.result))); peer.send({ t, re: n, ...o }) })
  }
  const pid = () => JSON.parse(fs.readFileSync(path.join(home, 'history.json'), 'utf8')).pid as number
  return { home, say, join, pid }
}

test('a history damaged inside is set aside and filled from its backup', async () => {
  const h = await history()
  let c = await client(h.home), ask = await h.join()
  try {
    await until('the chat', async () => (await ask('search', { text: 'zebra' })).length === 1)
    await ask('save-collection', { name: 'Kept', items: [{ agent: 'claude', chatId: id(1) }] })
    const backups = path.join(h.home, 'backups')
    // a first backup may be on its way, under another name until it is whole
    await until('the first backup', () => fs.existsSync(backups) && fs.readdirSync(backups).length > 0 && !fs.readdirSync(backups).some((f) => f.endsWith('.new')), 20_000)
    for (const f of fs.readdirSync(backups)) fs.rmSync(path.join(backups, f))
    await ask('refresh')
    await until('the backup', () => fs.existsSync(backups) && fs.readdirSync(backups).some((f) => f.endsWith('.json')))
    const pid = h.pid()
    await c.quit()
    await until('it to end', () => !alive(pid))
    const file = path.join(h.home, 'history.db'), size = fs.statSync(file).size, f = fs.openSync(file, 'r+'), from = Math.ceil(size / 4 / 4096) * 4096
    fs.writeSync(f, Buffer.alloc(Math.floor(size / 2), 0x5a), 0, Math.floor(size / 2), from); fs.closeSync(f)
    h.say('giraffe')
    c = await client(h.home)
    await until('it to work again', async () => {
      try { ask = await h.join(); return (await Promise.race([ask('search', { text: 'giraffe' }), sleep(1000).then(() => [])])).length === 1 } catch { return false }
    }, 40_000)
    assert.deepEqual((await ask('collections')).map((x: any) => x.name), ['Kept'])
    assert.ok(fs.readdirSync(h.home).some((x) => x.startsWith('history.damaged-')), 'the damaged one is gone')
  } finally { await c.quit(); process.env.SHELLBAY_HISTORY = '0' }
})

test('nothing is reported as saved while the history moves away', async () => {
  const h = await history(), c = await client(h.home)
  try {
    let ask = await h.join()
    await until('the chat', async () => (await ask('search', { text: 'zebra' })).length === 1)
    const to = path.join(h.home, 'elsewhere'), pid = h.pid()
    fs.mkdirSync(to)
    const outcome = (p: Promise<any>) => Promise.race([p.then(() => 'saved', () => 'refused'), sleep(5000).then(() => 'no answer')])
    const moved = ask('move', { folder: to }), saved = outcome(ask('save-collection', { name: 'Late', items: [] })), kept = outcome(ask('keep', { days: 90 }))
    await moved
    assert.equal(await kept, 'refused')
    const said = await saved
    await until('it to start again', () => !alive(pid))
    ask = await h.join()
    assert.equal((await ask('collections')).some((x: any) => x.name === 'Late'), said === 'saved', `it said ${said}`)
  } finally { await c.quit(); process.env.SHELLBAY_HISTORY = '0' }
})
