import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, engines, launch, newHome, until } from './drive.mjs'

test('A chat that only sits there shows Asleep, comes back when it is opened, and the setting can turn sleeping off', async () => {
  const home = newHome(), { claude } = engines(home)
  process.env.SHELLBAY_SLEEP_MS = '2000' // instead of half an hour
  const app = await launch(home)
  delete process.env.SHELLBAY_SLEEP_MS
  try {
    const p = await app.page(), q = JSON.stringify
    const send = async (text) => {
      await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
      await p.key('Enter')
    }
    const row = (id) => p.eval(`return document.querySelector('[data-session=${q(id)}]')?.innerText??''`)
    const open = async (id) => { await p.eval(`document.querySelector('[data-session=${q(id)}]').click()`); await until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`)) }
    const replies = () => p.eval(`return (document.querySelector('.reading-view')?.innerText.match(/Hello from the engine/g)??[]).length`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const a = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    const b = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)

    await open(a.id)
    await send('hello')
    await until('its reply', async () => (await replies()) === 1)
    await new Promise((r) => setTimeout(r, 5000))
    assert.doesNotMatch(await row(a.id), /Asleep/, 'the chat on screen stays awake')

    await open(b.id)
    await until('the other chat to sleep once it is not on screen', async () => /Asleep/.test(await row(a.id)), 20_000)
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'sleep-row.png'))

    await open(a.id)
    await until('it to wake', async () => !/Asleep/.test(await row(a.id)))
    await send('hello')
    await until('it to answer after waking', async () => (await replies()) >= 1 && /Done|Idle/.test(await row(a.id)))

    // turned off, a chat that is not on screen stays as it is
    const click = (text, at = 'main') => p.eval(`const b=[...document.querySelectorAll(${q(`${at} button`)})].find(b=>!b.closest('[hidden]')&&(b.innerText.trim()===${q(text)}||b.ariaLabel===${q(text)}));if(!b)throw new Error('not there: '+${q(text)});b.click()`)
    await click('Settings', 'body')
    const choose = (v) => p.eval(`const s=document.querySelector('.settings:not([hidden]) select[aria-label="Put chats to sleep"]');if(!s)throw new Error('no setting');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,${q(v)});s.dispatchEvent(new Event('change',{bubbles:true}))`)
    await until('the setting', () => p.eval(`return !!document.querySelector('.settings:not([hidden]) select[aria-label="Put chats to sleep"]')`))
    await choose('0')
    await until('it saved', () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'sleep.json'), 'utf8')).minutes === 0 } catch { return false } })
    await p.key('Escape')
    await open(b.id)
    await new Promise((r) => setTimeout(r, 6000))
    assert.doesNotMatch(await row(a.id), /Asleep/, 'sleeping is off')
  } finally { app.killTree(); await endKeeper(home) }
})
