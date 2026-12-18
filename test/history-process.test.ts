import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { connect } from './client/wire.ts'
import { alive, client, newHome, until } from './helpers.ts'

process.env.SHELLBAY_HISTORY = '1'
after(() => { process.env.SHELLBAY_HISTORY = '0' })
const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
const say = (h: string, n: number, text: string) => { const f = path.join(h, 'c', 'projects', 'a', `${id(n)}.jsonl`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), cwd: h, entrypoint: 'cli', message: { content: text } }) + '\n') }
function setup() {
  const h = newHome()
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(h, 'c'), CODEX_HOME: path.join(h, 'x'), COPILOT_HOME: path.join(h, 'p') })
  return h
}
async function history(h: string) {
  const peer = await until('the history process', () => connect(h, 'history').catch(() => null))
  let n = 0
  const waiting = new Map<number, (m: any) => void>()
  peer.onMessage((m) => waiting.get(m.re)?.(m))
  const ask = (t: string, o: object = {}) => new Promise<any>((done, fail) => { waiting.set(++n, (m) => (m.error ? fail(new Error(m.error)) : done(m.result))); peer.send({ t, re: n, ...o }) })
  return { peer, ask, find: (text: string) => ask('search', { text }) }
}
const pidOf = (h: string) => JSON.parse(fs.readFileSync(path.join(h, 'history.json'), 'utf8')).pid as number

test('it reads the chats, follows shellBay’s own sessions, and ends with the keeper', async () => {
  const h = setup()
  say(h, 1, 'zebra crossing')
  const c = await client(h), x = await history(h)
  await until('the chat', async () => (await x.find('zebra')).length === 1)
  const s = await c.start('ping -n 30 127.0.0.1', h)
  await c.ask('rename', { id: s, title: 'Steady ping' })
  const [hit] = await until('the command', async () => { const r = await x.find('steady ping'); return r.length && r })
  assert.deepEqual([hit.agent, hit.chatId, hit.asked], ['command', s, 'ping -n 30 127.0.0.1'])
  assert.deepEqual((await x.ask('days', {})).map((d: any) => d.title), ['Steady ping', 'zebra crossing'])
  await assert.rejects(x.ask('nonsense'), /does not know/)
  say(h, 2, 'giraffe')
  await x.ask('refresh')
  await until('the new chat', async () => (await x.find('giraffe')).length === 1)
  const pid = pidOf(h)
  await c.quit()
  await until('it to end', () => !alive(pid))
})

test('what is sent while the agent works shows as the latest request', async () => {
  const h = setup(), agent = path.join(h, 'agent.mjs')
  fs.writeFileSync(agent, `import fs from 'node:fs'
    const s = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--settings') + 1], 'utf8')), k = s.hooks.UserPromptSubmit[0].hooks[0]
    await fetch(k.url, { method: 'POST', headers: k.headers, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: '${id(1)}', prompt: 'Round the totals' }) }); setInterval(() => {}, 1000)`)
  fs.writeFileSync(path.join(h, 'claude.cmd'), `@node "${agent}" %*`)
  say(h, 1, 'Round the totals')
  const c = await client(h), s = await c.ask('create', { command: '.\\claude.cmd', cwd: h }), x = await history(h)
  await until('it to work', () => c.sessions.get(s.id)!.asked === 'Round the totals' && c.sessions.get(s.id)!.status === 'working')
  await until('the chat', async () => (await x.find('totals')).length === 1)
  fs.appendFileSync(path.join(h, 'c', 'projects', 'a', `${id(1)}.jsonl`), JSON.stringify({ type: 'attachment', timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt: 'And the tax', commandMode: 'prompt' } }) + '\n')
  await until('the newer request', () => c.sessions.get(s.id)!.asked === 'And the tax')
  await c.quit()
})

test('opening and closing sessions builds the timeline', async () => {
  const h = setup(), c = await client(h), x = await history(h), sizes = async () => (await x.ask('moments')).map((m: any) => m.items.length)
  const one = await c.start('ping -n 60 127.0.0.1', h)
  await until('the first moment', async () => (await sizes()).length === 1)
  await c.start('ping -n 61 127.0.0.1', h)
  await until('the second', async () => (await sizes()).length === 2)
  await c.ask('close', { id: one })
  await until('the third', async () => (await sizes()).length === 3)
  assert.deepEqual(await sizes(), [1, 2, 1])
  await c.quit()
})

test('when it is killed, sessions go on and it comes back with what it had', async () => {
  const h = setup()
  for (let n = 1; n < 6; n++) say(h, n, `zebra ${n}`)
  const c = await client(h), s = await c.start('ping -n 60 127.0.0.1', h)
  await history(h)
  const first = await until('its pid', () => { try { return pidOf(h) } catch { return null } })
  process.kill(first)
  const x = await until('another one', async () => { try { return pidOf(h) === first ? null : await history(h) } catch { return null } })
  await until('every chat', async () => (await x.find('zebra')).length === 5)
  assert.equal(c.sessions.get(s)!.endedAt, null)
  await c.quit()
})

test('three failures in a row stop it, and the window is told', async () => {
  const h = setup(), told: any[] = []
  fs.mkdirSync(path.join(h, 'history.db')) // a folder there cannot be opened as a database
  const c = await client(h, (m) => { if (m.t === 'history') told.push(m) })
  await until('the warning', () => told.some((m) => m.ok === false))
  const s = await c.start('ping -n 3 127.0.0.1', h)
  assert.equal(c.sessions.get(s)!.endedAt, null)
  await c.quit()
})
