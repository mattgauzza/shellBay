// The plan limits of an agent account are kept once: what any chat hears shows in every chat, in every project, and after a restart.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { endKeeper, engines, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
test('What one chat hears of its plan shows in every chat, and a ring shows how full a chat is', async () => {
  const home = newHome(), { claude, codex } = engines(home), q = JSON.stringify, ID = '00000001-0000-4000-8000-0000000000aa'
  const one = path.join(home, 'one'), two = path.join(home, 'two')
  for (const d of [one, two]) fs.mkdirSync(d)
  // what the first chat said before, in Claude's own log, so it is known how much it holds
  const logs = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'), 'projects', one.replace(/[^a-zA-Z0-9]/g, '-')), had = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = path.dirname(path.dirname(logs))
  fs.mkdirSync(logs, { recursive: true })
  fs.writeFileSync(path.join(logs, `${ID}.jsonl`), [{ type: 'user', message: { role: 'user', content: 'Hello' } }, { type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-fake-5', content: [{ type: 'text', text: 'Hi.' }], usage: { input_tokens: 2000, cache_creation_input_tokens: 0, cache_read_input_tokens: 82000, output_tokens: 500 } } }].map((l) => JSON.stringify({ sessionId: ID, cwd: one, timestamp: new Date().toISOString(), ...l })).join('\n') + '\n')
  let app = await launch(home)
  try {
    let p = await app.page()
    const go = (id) => p.eval(`document.querySelector('[data-session=${q(id)}]').click()`)
    const card = async (n) => { await p.eval(`document.querySelectorAll('.composer .limits .ring')[${n}].click()`); const t = await p.eval(`return document.querySelector('.limits-card')?.innerText??''`); await p.key('Escape'); return t }
    const ring = () => p.eval(`return [...document.querySelectorAll('.composer .limits .ring')].map(b=>b.title)`)
    const cards = () => p.eval(`return [...document.querySelectorAll('.usage .plans .card')].map(c=>c.innerText.replace(/\\s+/g,' '))`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const make = (command, cwd, more = '') => p.eval(`return (await bay.ask('create',{command:${q(command)},cwd:${q(cwd)}${more}})).id`)
    const a = await make(claude, one, `,chatId:${q(ID)}`), b = await make(claude, two), c = await make(codex, two)
    await go(b)
    await until('its message box', () => p.eval(`return !!document.querySelector('.composer')`))
    assert.deepEqual(await ring(), [], 'nothing is known yet')

    // the chat in the other project hears its limits, and this one has them at once
    await p.eval(`await bay.say(${q(a)},'hello')`)
    await until('the limits here', async () => (await ring()).join() === "Claude's plan: 29% of the 5-hour limit used")
    assert.match(await card(0), /5-hour limit[\s\S]*Resets at[\s\S]*29%[\s\S]*Weekly · all models[\s\S]*12%/)
    // later one hears only its 5-hour limit, and the weekly one stays
    await p.eval(`await bay.say(${q(a)},'spent')`)
    await until('the newer number here', async () => (await ring()).join() === "Claude's plan: 100% of the 5-hour limit used")
    assert.match(await card(0), /100%[\s\S]*Weekly · all models[\s\S]*12%/)

    // the chat that said how much it holds has a ring for that too
    await go(a)
    await until('both rings', async () => (await ring()).length === 2)
    assert.match((await ring())[0], /^This chat's context: 42% full$/)
    assert.match(await card(0), /Context full[\s\S]*84K of 200K tokens[\s\S]*42%[\s\S]*2K[\s\S]*82K[\s\S]*500/)

    // in Usage each agent has its card, this chat's first
    await go(c)
    await until('the Usage tab', () => p.eval(`const u=[...document.querySelectorAll('aside.files .views button')].find(b=>b.innerText.trim()==='Usage');u?.click();return !!u`))
    await until('Claude in a Codex chat', async () => (await cards()).some((t) => /^Claude Updated .*100%.*12%/.test(t)))
    await go(a)
    await until('its context in Usage', () => p.eval(`return /84K of 200K tokens/.test(document.querySelector('.usage')?.innerText??'')`))
    await p.shot(path.join(shots, 'plans-usage.png'))

    // and after shellBay and its keeper start again, before any chat says anything
    await until('it is saved', () => fs.existsSync(path.join(home, 'plans.json')) && JSON.parse(fs.readFileSync(path.join(home, 'plans.json'), 'utf8'))[0].limits.five_hour.used_percentage === 100)
    app.killTree(); await endKeeper(home)
    app = await launch(home); p = await app.page()
    await until('the chats again', () => p.eval(`return !!document.querySelector('[data-session=${q(b)}]')`))
    await go(b)
    await until('the same limits', async () => (await ring()).join() === "Claude's plan: 100% of the 5-hour limit used")
  } finally { app.killTree(); await endKeeper(home); if (had === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = had }
})
