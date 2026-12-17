import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { alive, client, newHome, until } from './helpers.ts'

process.env.SHELLBAY_SSH = path.join(import.meta.dirname, '../app/target/debug/examples/pretend_ssh.exe')
const freePort = () => new Promise<number>((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => r(port)) }) })
const listens = (port: number) => new Promise<boolean>((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true) }); s.on('error', () => r(false)) })

test('a session on a server runs there, says when it was cut off, and continues its chat', async () => {
  const c = await client(newHome())
  try {
    const { id } = await c.ask('create', { server: 'box', cwd: '~/app', command: 'claude --model haiku' })
    await c.ask('attach', { id, cols: 400, rows: 30 })
    await until('ssh', () => c.has(id, /"--","box","cd ~\/'app' && exec .*claude --model haiku --session-id=[0-9a-f-]{36}'"/))
    const s = () => c.sessions.get(id)! as any, chat = s().remote.chat
    assert.deepEqual([s().agent, s().project, s().projectRoot, s().cwd, s().chatId], ['command', 'box', 'ssh://box', '~/app', null])
    c.peer.send({ t: 'write', id, data: 'drop\r' })
    await until('it to be cut off', () => s().endedAt && s().remote.lost)
    await c.ask('reopen', { id })
    await c.ask('attach', { id, cols: 400, rows: 30 })
    await until('the same chat', () => c.has(id, `claude --model haiku --resume=${chat}'`))
    assert.equal(s().remote.lost, false)
    c.peer.send({ t: 'write', id, data: 'exit\r' })
    await until('it to end', () => s().endedAt)
    assert.equal(s().remote.lost, false, 'ending by itself is not being cut off')
    await assert.rejects(c.ask('create', { server: '-oProxyCommand=calc', command: '' }), /name@address/)
  } finally { await c.quit() }
})

test('port forwards connect, try again, and say what they need', async () => {
  const home = newHome(), seen: string[] = []
  let now: any[] = []
  const c = await client(home, (m) => { if (m.t === 'tunnels') { now = m.tunnels; for (const t of now) seen.push(`${t.host} ${t.state}`) } })
  const of = (host: string) => now.find((t) => t.host === host), port = await freePort()
  try {
    await c.ask('save-tunnel', { host: 'box', port, to: '5432', auto: true })
    await until('it to be on', () => of('box')?.state === 'on')
    assert.equal(await listens(port), true)
    assert.equal(of('box').to, 'localhost:5432')
    for (const host of ['locked', 'changed', 'away', 'drops']) await c.ask('save-tunnel', { host, port: await freePort(), to: 'db:1' })
    await until('what each needs', () => of('locked')?.state === 'sign-in' && of('changed')?.state === 'changed' && of('away')?.state === 'waiting')
    await until('it to come back by itself', () => seen.some((s, i) => s === 'drops on' && seen.slice(0, i).includes('drops waiting')))
    await assert.rejects(c.ask('save-tunnel', { host: 'other', port, to: '1' }), /already uses port/)

    const s = await c.ask('tunnel-sign-in', { id: of('locked').id })
    await c.ask('attach', { id: s.id, cols: 400, rows: 30 })
    await until('a terminal that asks', () => c.has(s.id, `"-L","127.0.0.1:${of('locked').port}:db:1","--","locked"`))
    await c.ask('tunnel', { id: of('box').id, on: false })
    await until('it to be off', async () => of('box').state === 'off' && !(await listens(port)))
    await c.ask('drop-tunnel', { id: of('away').id })
    await until('it to be gone', () => !of('away'))
  } finally { await c.quit() }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'tunnels.json'), 'utf8')).map((t: any) => t.host), ['box', 'locked', 'changed', 'drops'])
  const again = await client(home, (m) => { if (m.t === 'tunnels') now = m.tunnels })
  try { await until('it to connect at the start', () => of('box')?.state === 'on'); assert.equal(of('drops').state, 'off') } finally { await again.quit() }
  await until('nothing to be left behind', async () => !(await listens(port)))
})

test('what a command prints is kept, ten thousand lines of it', async () => {
  const c = await client(newHome())
  try {
    const id = await c.start('1..12000 | % { "line $_" }')
    // it once did not end in time, and nobody could tell why
    await until('it to end', () => c.sessions.get(id)!.endedAt, 60_000).catch(async (e) => {
      const { status, note } = c.sessions.get(id)!, pid = await c.ask('process', { id })
      throw new Error(`${e.message}: ${status} ${note}, process ${pid} ${pid && alive(pid) ? 'runs' : 'is gone'}, the last it said: ${JSON.stringify((c.text.get(id) ?? '').slice(-200))}`)
    })
    const lines = (await until('it to be kept', () => c.ask('output', { id }))).split('\n')
    assert.ok(lines.length >= 10_000 && lines.length < 10_200 && lines.at(-1) === 'line 12000', `${lines.length} ${lines.at(-1)}`)
  } finally { await c.quit() }
})
