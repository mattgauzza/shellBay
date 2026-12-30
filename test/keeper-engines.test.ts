import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { alive, client, newHome, sleep, until } from './helpers.ts'
import { running, engine, answers } from './keeper-helpers.ts'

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
