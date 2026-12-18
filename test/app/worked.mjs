import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')

test('The home page shows how long each agent worked, and agents on this PC are offered', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), bin = path.join(home, 'bin'), was = process.env.PATH
  for (const d of [shop, bin, path.join(home, '.claude', 'projects', 'a'), path.join(home, '.claude-work', 'projects', 'a'), path.join(home, 'x', 'sessions')]) fs.mkdirSync(d, { recursive: true })
  for (const a of ['claude', 'agy', 'qwen']) fs.writeFileSync(path.join(bin, `${a}.cmd`), '@echo off\r\necho pretend\r\nping -n 120 127.0.0.1 >nul\r\n')
  Object.assign(process.env, { PATH: `${bin};${was}`, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  // a request and an answer every 5 minutes, for as many minutes as given, on each of the last days
  let n = 0
  const midday = (ago) => { const d = new Date(); d.setHours(0, 1, 0, 0); d.setDate(d.getDate() - ago); return d.getTime() }
  const chat = (account, ago, minutes) => {
    const id = `${String(++n).padStart(8, '0')}-0000-4000-8000-000000000000`, at = (m) => new Date(midday(ago) + m * 60_000).toISOString(), rows = [{ type: 'user', entrypoint: 'cli', cwd: shop, timestamp: at(0), message: { content: 'Fix the cart' } }]
    for (let m = 5; m <= minutes; m += 5) rows.push({ type: 'assistant', timestamp: at(m), message: { id: `m${m}`, model: 'claude-opus-5-5', usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 9000, output_tokens: 1000 }, content: [{ type: 'text', text: 'Done.' }] } })
    fs.writeFileSync(path.join(home, account, 'projects', 'a', `${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  }
  ;[300, 480, 200, 60, 240, 400].forEach((m, i) => chat('.claude', 6 - i, m))
  chat('.claude-work', 1, 90); chat('.claude-work', 3, 45)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify, part = () => p.eval(`return document.querySelector('.worked')?.innerText??''`)
    await until('the sums', async () => /Claude\s*0 min\s*today\s*28 h\s*in 7 days[\s\S]*Claude work\s*0 min\s*today\s*2 h 15 min\s*in 7 days/.test(await part()))
    assert.equal(await p.eval(`return document.querySelectorAll('.worked .card').length`), 2, 'agents that did nothing are left out')
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.worked .card')].map(c=>[...c.querySelectorAll('.bars i')].map(i=>Math.round(i.offsetHeight/i.parentElement.clientHeight*10)))`), [[6, 10, 4, 1, 5, 8, 0], [0, 0, 0, 1, 0, 2, 0]], 'one scale for both')
    await p.eval(`document.querySelectorAll('.worked .bars button')[1].dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`)
    await until('a day', async () => /8 h worked\s*192K tokens, and 864K from the cache/.test(await part()))
    await p.shot(path.join(shots, 'worked.png'))
    await p.eval(`[...document.querySelectorAll('.worked input')][1].click()`)
    await until('the tokens', async () => /0\s*today\s*672K\s*in 7 days/.test(await part()))

    // what is on this PC is offered, also in the window that asks what to run
    await p.eval(`[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='New session').click()`)
    await until('the agents', () => p.eval(`const t=[...document.querySelectorAll('.sheet .launchers b')].map(s=>s.innerText);return t.includes('Antigravity')&&t.includes('Qwen')&&!t.includes('Aider')`))
    await p.shot(path.join(shots, 'agents.png'))
    await p.key('Escape')

    // going on after a limit can be set for each agent
    await p.eval(`document.querySelector('[aria-label^="Settings"],[title^="Settings"]').click()`)
    const set = () => p.eval(`const s=[...document.querySelectorAll('.settings section')].find(s=>/usage limit/.test(s.innerText));return [...s.querySelectorAll('input')].map(i=>i.disabled?null:i.checked)`)
    await until('the settings', async () => JSON.stringify(await set().catch(() => 0)) === '[true,true,true]')
    await p.eval(`const s=[...document.querySelectorAll('.settings section')].find(s=>/usage limit/.test(s.innerText));s.scrollIntoView();s.querySelectorAll('input')[1].click()`)
    await until('the choice', async () => JSON.stringify(await set()) === '[true,false,true]')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'resume.json'), 'utf8')), { codex: false })
    await p.shot(path.join(shots, 'limits.png'))
    p.close()
  } finally { app.killTree(); process.env.PATH = was; await endKeeper(home) }
})
