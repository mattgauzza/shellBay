import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { alive, client, sleep, until } from './helpers.ts'
import { keeperPid, engine, SOON, served, pids, answers, asleep } from './keeper-helpers.ts'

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
