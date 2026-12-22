// A check by hand against the real Claude and Codex: node --no-warnings test/real-engine.manual.ts
import path from 'node:path'
import { client, newHome, until } from './helpers.ts'

async function run(agent: string, steps: (say: (t: string) => Promise<void>, ev: any[], c: any, id: string, now: () => any) => Promise<void>) {
  const home = newHome(), events: any[] = []
  process.env.SHELLBAY_ENGINE = '1'
  const c = await client(home, (m) => { if (m.t === 'engine') events.push(m.e) })
  const s = await c.ask('create', { command: agent, cwd: home })
  const now = () => c.sessions.get(s.id)!
  try {
    await until(`${agent} to start`, () => events.some((e) => e.k === 'now') || now().status === 'ended', 60000)
    console.log(agent, 'now:', JSON.stringify(events.find((e) => e.k === 'now')), 'choices:', JSON.stringify(events.find((e) => e.k === 'choices'))?.slice(0, 300))
    await steps(async (text) => { const from = events.length; await c.ask('say', { id: s.id, text }); await until('the turn to end', () => events.slice(from).some((e) => e.k === 'turnEnd') || now().status === 'ended', 180000) }, events, c, s.id, now)
  } finally {
    await until('its status', () => now().status !== 'working', 5000).catch(() => {})
    console.log(agent, 'last choices:', JSON.stringify(events.findLast((e) => e.k === 'choices'))?.slice(0, 200))
    console.log(agent, 'status:', now().status, 'note:', now().note, 'kinds:', [...new Set(events.map((e) => e.k))].join(','))
    await c.quit()
  }
}
const reply = (ev: any[]) => { const i = ev.findLastIndex((e) => e.k === 'turn'); return ev.slice(i).filter((e) => e.k === 'text').map((e) => e.d).join('') }

if (!process.argv.includes('codex')) await run('claude', async (say, ev, c, id, now) => {
  await say('Reply with just the word ok.'); console.log('claude reply 1:', JSON.stringify(reply(ev)))
  await say(`What colour is the picture @${path.resolve('out/blue.png')}? One word.`); console.log('claude picture:', JSON.stringify(reply(ev)))
  const from = ev.length
  void c.ask('say', { id, text: 'Use the Bash tool to run exactly: echo shellbay-check. Then reply with its output only.' })
  await until('an ask or the end', () => ev.slice(from).some((e) => e.k === 'ask' || e.k === 'turnEnd'), 180000)
  const ask = ev.slice(from).find((e) => e.k === 'ask')
  console.log('claude ask:', ask ? `${ask.tool} ${ask.about}` : 'none (it was allowed already)', 'status:', now().status, now().note)
  if (ask) await c.ask('answer', { id, ask: ask.ask, allow: 'once' })
  await until('the end', () => ev.slice(from).some((e) => e.k === 'turnEnd'), 180000); console.log('claude after bash:', JSON.stringify(reply(ev)))
})
await run('codex', async (say, ev) => { await say('Reply with just the word ok.'); console.log('codex reply:', JSON.stringify(reply(ev))) })
process.exit(0)
