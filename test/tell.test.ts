// Chats send each other messages through shellBay: an agent uses shellBay's tools, and the other chat gets the message with who sent it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { client, newHome, until } from './helpers.ts'
import { EXE } from './client/ensure.ts'

/** Two pretend Claude chats in one keeper, the second called Painter. */
async function two() {
  const home = newHome(), fake = path.join(import.meta.dirname, 'engine-fake.mjs'), file = path.join(home, 'claude.cmd')
  fs.writeFileSync(file, `@set "ENGINE_FAKE_LOG=${path.join(home, 'engine.log')}"\r\n@node "${fake}" claude %*\r\n`)
  const was = process.env.SHELLBAY_ENGINE
  process.env.SHELLBAY_ENGINE = '1'
  const c = await client(home)
  if (was === undefined) delete process.env.SHELLBAY_ENGINE; else process.env.SHELLBAY_ENGINE = was
  const a = (await c.ask('create', { command: `& "${file}"`, cwd: home })).id as string
  const b = (await c.ask('create', { command: `& "${file}"`, cwd: home })).id as string
  const told = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8') } catch { return '' } }
  await until('both to start', () => (told().match(/^ARGS .*--input-format/gm) ?? []).length === 2)
  await c.ask('rename', { id: b, title: 'Painter' })
  await c.ask('rename', { id: a, title: 'Reviewer' })
  return { home, c, a, b, told }
}

test('a chat sends another a message by its name, which arrives saying who sent it, and the two show as talking', async () => {
  const { c, a, b, told } = await two()
  await c.ask('tell', { from: a, to: 'painter', text: 'Read the FOR CODEX part of LOOP.md' })
  // a line can be read while it is still being written, so only whole ones count
  const saidLines = () => told().split('\n').filter((l) => l.startsWith('SAID ')).flatMap((l) => { try { return [JSON.parse(l.slice(5)) as string] } catch { return [] } })
  const said = await until('the message to arrive', () => saidLines().find((t) => t.includes('LOOP.md')))
  assert.match(said, /^\[Message from "Reviewer"/, 'it says who sent it')
  assert.match(said, /send_message/, 'and how to answer')
  await until('the list to know', () => c.sessions.get(b)?.heard?.some((h: any) => h.from === a))
  assert.equal(c.sessions.get(b)!.heard![0].said, 'Read the FOR CODEX part of LOOP.md')
  await c.quit()
})

test('a message to a chat that is not there, or to itself, is refused with what can be done', async () => {
  const { c, a } = await two()
  await assert.rejects(c.ask('tell', { from: a, to: 'Nobody', text: 'hi' }), /No chat is called "Nobody"\. Chats: Painter/)
  await assert.rejects(c.ask('tell', { from: a, to: 'Reviewer', text: 'hi' }), /itself/)
  await assert.rejects(c.ask('tell', { from: a, to: 'Painter', text: '' }), /nothing/i)
  const list = await c.ask('chats', { from: a })
  assert.deepEqual(list.map((x: any) => [x.name, x.agent, x.takesMessages]), [['Painter', 'claude', true]], 'the others, not itself')
  await c.quit()
})

test('an agent reaches other chats through the tools shellBay gives it', async () => {
  const { home, c, a, told } = await two()
  const p = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: a }, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = readline.createInterface({ input: p.stdout! }), got = new Map<number, any>()
  lines.on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
  const call = async (id: number, method: string, params: object = {}) => { p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); await until(`an answer to ${method}`, () => got.has(id)); return got.get(id) }
  const hello = await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(hello.result.serverInfo.name, 'shellbay')
  p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const tools = await call(2, 'tools/list')
  assert.deepEqual(tools.result.tools.map((t: any) => t.name).sort(), ['browser_click', 'browser_errors', 'browser_go', 'browser_key', 'browser_open', 'browser_read', 'browser_screenshot', 'browser_scroll', 'browser_select', 'browser_tabs', 'browser_type', 'browser_upload', 'browser_wait', 'cancel_scheduled', 'leave_group', 'list_chats', 'list_scheduled', 'offer_chat', 'open_terminal', 'publish_artifact', 'read_chat', 'read_terminal', 'remove_from_group', 'restart_terminal', 'schedule_task', 'search_chats', 'send_message', 'show_artifact', 'stop_terminal', 'type_in_terminal', 'update_plan', 'wrap_up'])
  const list = await call(3, 'tools/call', { name: 'list_chats', arguments: {} })
  assert.match(list.result.content[0].text, /Painter/)
  const sent = await call(4, 'tools/call', { name: 'send_message', arguments: { to: 'Painter', message: 'hello from the tools' } })
  assert.equal(sent.result.isError, false, sent.result.content[0].text)
  await until('it to arrive', () => told().includes('hello from the tools'))
  const wrong = await call(5, 'tools/call', { name: 'send_message', arguments: { to: 'Nobody', message: 'x' } })
  assert.equal(wrong.result.isError, true)
  p.kill()
  await c.quit()
})

test('the browser tools come with the Browser tab setting, on unless turned off, and only a chat with its key may use them', async () => {
  const { home, c, a } = await two()
  const p = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: a, SHELLBAY_BROWSER_KEY: 'not-its-key' }, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = readline.createInterface({ input: p.stdout! }), got = new Map<number, any>()
  lines.on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
  const call = async (id: number, method: string, params: object = {}) => { p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); await until(`an answer to ${method}`, () => got.has(id)); return got.get(id) }
  const names = (await call(1, 'tools/list')).result.tools.map((t: any) => t.name)
  for (const n of ['browser_open', 'browser_read', 'browser_click', 'browser_type', 'browser_screenshot', 'browser_tabs']) assert.ok(names.includes(n), n)
  const read = await call(2, 'tools/call', { name: 'browser_read', arguments: {} })
  assert.equal(read.result.isError, true)
  assert.match(read.result.content[0].text, /Only a chat that shellBay runs/)
  p.kill()
  await c.quit()
})
