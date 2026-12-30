import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { alive, client, sleep, until } from './helpers.ts'
import { engine, answers, asleep } from './keeper-helpers.ts'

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
