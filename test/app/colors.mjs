import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')

test('A project has one color in its tabs and in the list, and it can be changed. Agents have one too', async () => {
  const home = newHome(), bin = path.join(home, 'bin')
  for (const d of ['shop', 'site', 'bin', 'c', 'x', 'p']) fs.mkdirSync(path.join(home, d))
  for (const a of ['claude', 'codex']) fs.writeFileSync(path.join(bin, `${a}.cmd`), '@ping -n 300 127.0.0.1 >nul\r\n')
  const before = process.env.PATH
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_SHELLS: '0', PATH: `${bin};${before}` })
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const click = (text, at = 'main') => p.eval(`const b=[...document.querySelectorAll(${q(`${at} button`)})].find(b=>!b.closest('[hidden]')&&(b.innerText.trim()===${q(text)}||b.ariaLabel===${q(text)}));if(!b)throw new Error('not there: '+${q(text)});b.click()`)
    const group = (what) => p.eval(`return getComputedStyle(document.querySelector(${q(what)})).getPropertyValue('--group').trim()`)
    const ink = (agent) => p.eval(`return getComputedStyle(document.querySelector(${q(`aside .by-${agent}`)})).color`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    for (const [command, d] of [['claude', 'shop'], ['codex', 'site']]) await p.eval(`await bay.ask('create',{command:${q(command)},cwd:${q(path.join(home, d))}})`)
    await until('both', () => p.eval(`return document.querySelectorAll('.tabs .lead').length===2&&document.querySelectorAll('aside .by').length===2`))
    const shop = await group('aside [data-project=shop]'), site = await group('aside [data-project=site]')
    assert.match(shop, /^#[0-9a-f]{6}$/); assert.notEqual(shop, site)
    assert.deepEqual([await group('.tabs .lead'), await group('.tabs .lead ~ .lead')].sort(), [shop, site].sort())
    const own = await ink('claude'); assert.notEqual(own, await ink('codex'))
    await p.eval(`document.querySelector('aside [data-project=shop] .project').click()`)
    await until('its page', () => p.eval(`return !!document.querySelector('.project-page:not([hidden])')`))
    await p.shot(path.join(shots, 'colors-project.png'))
    await click('Project settings'); await until('the colors', () => p.eval(`return document.querySelectorAll('.project-settings .colors button').length===13`))
    await click('Coral'); await until('it in the list', async () => await group('aside [data-project=shop]') === '#de7c5a')
    assert.ok([await group('.tabs .lead'), await group('.tabs .lead ~ .lead')].includes('#de7c5a')); assert.equal(await group('aside [data-project=site]'), site)
    await p.shot(path.join(shots, 'colors-settings.png'))
    // any other color, dark enough that its name is white on it
    await p.eval(`const i=document.querySelector('.project-settings .colors input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'#402060');i.dispatchEvent(new Event('input',{bubbles:true}))`)
    await until('that one', async () => await group('aside [data-project=shop]') === '#402060')
    assert.equal(await p.eval(`return getComputedStyle(document.querySelector('.lead.here .of')).color`), 'rgb(255, 255, 255)')
    await click('Back to the project'); await until('the project', () => p.eval(`return !!document.querySelector('.project-page:not([hidden])')`))
    // an agent
    await click('Settings', 'body'); await until('the settings', () => p.eval(`return document.querySelectorAll('.settings:not([hidden]) .colored').length===3`))
    await p.eval(`document.querySelector('.colored [aria-label=Sky]').click()`); await until('its name', async () => await ink('claude') !== own)
    await p.eval(`document.querySelector('.colored').scrollIntoView({block:'center'})`); await p.shot(path.join(shots, 'colors-agents.png'))
    await p.eval(`[...document.querySelectorAll('.colored button')].find(b=>b.innerText==='Reset').click()`); await until('its own again', async () => await ink('claude') === own)
    // it is kept
    await p.eval(`setTimeout(()=>location.reload(),50)`)
    await until('the window again', async () => await group('aside [data-project=shop]').catch(() => '') === '#402060')
    p.close()
  } finally { process.env.PATH = before; app.killTree(); await endKeeper(home) }
})
