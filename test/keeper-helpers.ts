// What the tests of the keeper share: a command that stays, pretend agents as engines, and chats that fall asleep soon.
import fs from 'node:fs'
import path from 'node:path'
import { alive, client, newHome, sleep, until } from './helpers.ts'

export const STAY = `node -e "console.log('PID '+process.pid+' .');setInterval(()=>{},1000)"`
export const keeperPid = (home: string) => JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid as number
export async function running(c: Awaited<ReturnType<typeof client>>, command = STAY) {
  const id = await c.start(command)
  await until('the command', () => c.has(id, /PID \d+ \./))
  return { id, pid: +/PID (\d+)/.exec(c.text.get(id)!)![1] }
}
// Claude and Codex as engines, played by test/engine-fake.mjs
export async function engine(agent: 'claude' | 'codex', prompt?: string, env: Record<string, string> = {}) {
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
// sessions that only sit there are put to sleep after a while, which SHELLBAY_SLEEP_MS makes short here
export const SOON = { SHELLBAY_SLEEP_MS: '1500' }
export const served = (told: () => string) => { const m = /SERVE (\d+) (\d+)/.exec(told())!; return { port: +m[1], pid: +m[2] } }
/** The engines it started, not the quick looks at what the agent takes. */
export const pids = (told: () => string) => [...told().matchAll(/^ARGS .*--input-format.*\nPID (\d+)/gm)].map((m) => +m[1])
export const answers = async (port: number) => { try { return await (await fetch(`http://127.0.0.1:${port}/`)).text() } catch { return '' } }
export async function asleep() {
  const e = await engine('claude', undefined, SOON)
  await e.say('serve')
  await until('it to be done', () => e.now().status === 'done')
  const server = served(e.told), chat = e.now().chatId
  await until('it to sleep', () => e.now().status === 'asleep', 15_000)
  await until('its server to end', () => !alive(server.pid))
  return { ...e, server, chat }
}
