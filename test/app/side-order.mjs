import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')

test('The side list can be ordered by activity, your order, name, your groups or state, with pins on top', async () => {
  const home = newHome(), q = JSON.stringify, names = ['Cedar', 'apple', 'Birch']
  for (const n of names) fs.mkdirSync(path.join(home, n, '.git'), { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_SHELLS: '0' })
  const app = await launch(home)
  try {
    const p = await app.page()
    const order = () => p.eval(`return [...document.querySelectorAll('aside nav section.place[data-project]')].map(s=>s.dataset.project).join(' ')`)
    const groups = () => p.eval(`return [...document.querySelectorAll('aside nav .side-group h2')].map(h=>h.innerText).join(' | ')`)
    const choose = (item) => p.eval(`const b=[...document.querySelectorAll('.file-menu button')].find(b=>b.innerText.trim()===${q(item)});if(!b)throw new Error('no item '+${q(item)}+' in '+document.querySelector('.file-menu')?.innerText);b.click()`)
    const sortBy = async (item) => { await p.eval(`document.querySelector('aside [aria-label="Order the list"]').click()`); await until('the menu', () => p.eval(`return !!document.querySelector('.file-menu')`)); await choose(item) }
    const onProject = async (name, item) => { await p.eval(`const h=document.querySelector('aside section[data-project=${q(name)}] header');h.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:60,clientY:200}))`); await until('its menu', () => p.eval(`return !!document.querySelector('.file-menu')`)); await choose(item) }
    await until('the window', async () => /Start a session/.test(await p.text()))
    // the latest first, as before
    for (const n of names) { await p.eval(`await bay.ask('create',{command:'ping -n 170 127.0.0.1',cwd:${q(path.join(home, n))}})`); await new Promise((r) => setTimeout(r, 300)) }
    await until('the projects, the latest first', async () => (await order()) === 'Birch apple Cedar')

    await sortBy('A to Z')
    await until('A to Z', async () => (await order()) === 'apple Birch Cedar')
    await onProject('Cedar', 'Pin to the top')
    await until('the pin on top', async () => (await order()) === 'Cedar apple Birch' && await p.eval(`return !!document.querySelector('aside section[data-project=Cedar] .pinned')`))

    await sortBy('Your order')
    await onProject('Birch', 'Move down')
    await until('Birch moved down', async () => (await order()) === 'Cedar apple Birch')
    // it stays that way when the window opens again
    await p.eval(`location.reload()`)
    await until('the same order after a reload', async () => (await order()) === 'Cedar apple Birch', 20_000)

    await sortBy('Your groups')
    await sortBy('New group')
    await until('its name to be typed', () => p.eval(`return document.activeElement?.getAttribute('aria-label')==='Group name'`))
    await p.eval(`const i=document.activeElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'Clients');i.dispatchEvent(new Event('input',{bubbles:true}))`); await p.key('Enter')
    await until('the empty group', async () => (await groups()) === 'Pinned | Clients | Other projects')
    await onProject('apple', 'Move to Clients')
    await until('apple in the group', async () => (await order()) === 'Cedar apple Birch' && /Clients/.test(await p.eval(`return document.querySelector('aside section[data-project=apple]').closest('.side-section').innerText`)))
    await p.shot(path.join(shots, 'side-groups.png'))

    await sortBy('By state')
    await until('the sessions by state', async () => /^Running 3\b/.test((await p.eval(`return document.querySelector('aside nav section.by-state')?.innerText??''`)).replace(/\s+/g, ' ').trim()))
    assert.match(await p.eval(`return document.querySelector('aside nav section.by-state').innerText`), /Cedar/, 'each session says its project')
    await p.shot(path.join(shots, 'side-state.png'))
    p.close()
  } catch (e) {
    const p = await app.page().catch(() => null)
    if (p) { await p.shot(path.join(shots, 'side-order-failed.png')); e.message += '\n' + await p.eval(`return document.querySelector('aside').innerText`) }
    throw e
  } finally { app.killTree(); await endKeeper(home) }
})
