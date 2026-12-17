import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const id = (n) => `0000000${n}-0000-4000-8000-000000000000`, DAY = 86_400_000

test('History lists every chat by day, finds what was said, and continues one', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a')
  fs.mkdirSync(shop); fs.mkdirSync(folder, { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  const noon = new Date().setHours(12, 0, 0, 0)
  const chat = (n, title, at, asked, answer, entrypoint = 'cli') => fs.writeFileSync(path.join(folder, `${id(n)}.jsonl`), [{ type: 'user', entrypoint, cwd: shop, message: { content: asked } }, { type: 'assistant', message: { content: [{ type: 'text', text: answer }] } }, { type: 'ai-title', aiTitle: title }].map((l) => JSON.stringify({ timestamp: new Date(at).toISOString(), ...l })).join('\n') + '\n')
  chat(1, 'Cart total is a cent off', noon - DAY, 'Why is the cart total off by a cent?', 'Each line was rounded before the sum, so the half cents added up.')
  chat(2, 'Checkout page copy', noon - 3 * DAY, 'Rewrite the checkout page', 'Here is a shorter version.')
  chat(3, 'Nightly report', noon - DAY, 'Write the report', 'Done.', 'sdk-cli')
  const app = await launch(home)
  try {
    const p = await app.page(), main = () => p.eval(`return document.querySelector('main').innerText`)
    const click = (text) => p.eval(`const b=[...document.querySelectorAll('button')].find(b=>b.innerText.trim().startsWith(${JSON.stringify(text)}));if(!b)throw new Error('no button');b.click()`)
    const find = (text) => p.eval(`const i=document.querySelector('.history input[type=search]');i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event('input',{bubbles:true}))`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:'ping -n 60 127.0.0.1',cwd:${JSON.stringify(shop)}})`)
    await until('the recent chats', async () => /View more/.test(await p.text()))
    await p.eval(`document.querySelector('.menu button:nth-child(4)').click()`)
    await until('the chats', async () => /Today[\s\S]*ping -n 60[\s\S]*Yesterday[\s\S]*Cart total is a cent off[\s\S]*Checkout page copy/.test(await main()))
    assert.doesNotMatch(await main(), /Nightly report/)
    await p.shot(path.join(shots, 'history.png'))
    await p.eval(`document.querySelector('.history input[type=checkbox]').click()`)
    await until('the automated run', async () => /Nightly report/.test(await main()))
    await find('half cents')
    await until('only the match', async () => { const t = await main(); return /Cart total is a cent off[\s\S]*half cents/.test(t) && !/Checkout page copy/.test(t) })
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.history mark')].map(m=>m.innerText.toLowerCase())`), ['half', 'cents'])
    await p.shot(path.join(shots, 'history-search.png'))
    await find('no such words')
    await until('it to say so', async () => /Nothing matches/.test(await main()))

    await p.key('Ctrl+k')
    await p.type('half cents')
    // the list at the side has the title too
    await until('it in quick search too', async () => /Cart total is a cent off/.test(await main()))
    await p.shot(path.join(shots, 'palette-said.png'))
    await p.key('Enter')
    await until('the chat to be a session', () => p.eval(`return [...document.querySelectorAll('[data-session] b')].some(b=>b.innerText==='Cart total is a cent off')`))
    await until('the session to be on screen instead', () => p.eval(`return !document.querySelector('.history:not([hidden])')&&!!document.querySelector('.term')`))
    assert.equal(await p.eval(`return [...document.querySelectorAll('[role=tab]')].some(t=>t.innerText==='History')`), true, 'its tab stays')
    const tab = (name) => p.eval(`[...document.querySelectorAll('[role=tab]')].find(t=>t.innerText===${JSON.stringify(name)}).click()`)
    await tab('History')
    assert.equal(await p.eval(`return document.querySelector('.history input[type=search]').value`), 'no such words', 'it is as it was left')

    // one that cannot come back must not stop the others
    const lost = path.join(home, 'lost'); fs.mkdirSync(lost)
    const ids = await p.eval(`const a=[];for(const cwd of [${JSON.stringify(lost)},${JSON.stringify(shop)}])a.push((await bay.ask('create',{command:'ping -n 61 127.0.0.1',cwd})).id);return a`)
    await click('Timeline')
    await until('the moment', async () => /Today[\s\S]*4 sessions[\s\S]*Reopen all/.test(await main()))
    await p.shot(path.join(shots, 'timeline.png'))
    await click('Save as a collection')
    await until('the question', () => p.eval(`return !!document.querySelector('dialog input')`))
    await p.type('Monday'); await p.key('Enter')
    await click('Collections')
    await until('the collection', async () => /Monday\s*4 sessions/.test(await main()))
    await p.shot(path.join(shots, 'collections.png'))
    for (const one of ids) await p.eval(`await bay.ask('close',{id:${JSON.stringify(one)}})`)
    await sleep(11_000) // closing can be undone until then
    fs.rmSync(lost, { recursive: true, maxRetries: 10, retryDelay: 200 })
    await click('Reopen all')
    await until('what happened', async () => /Reopened 1\. Not opened: ping -n 61 127\.0\.0\.1 \(its folder is gone\)/.test(await p.text()))
    await p.eval(`document.querySelector('[aria-label="Close History"]').click()`)
    assert.equal(await p.eval(`return !!document.querySelector('.history')`), false)
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
