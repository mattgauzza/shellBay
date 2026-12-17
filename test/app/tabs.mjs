import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const STAY = (s) => `node -e "process.stdout.write('${s}');setInterval(()=>{},1000)"`

test('the header has a tab for each open session, and they stay when another project is chosen', async () => {
  const home = newHome(), app = await launch(home)
  try {
    const p = await app.page(), dirs = ['shop', 'blog'].map((n) => path.join(home, n))
    dirs.forEach((d) => fs.mkdirSync(d))
    await until('the window', async () => /Start a session/.test(await p.text()))
    const start = async (name, cwd) => { const id = await p.eval(`return (await bay.ask('create',{command:${JSON.stringify(STAY(name))},cwd:${JSON.stringify(cwd)}})).id`); await p.eval(`await bay.ask('rename',{id:'${id}',title:'${name}'})`); return id }
    const [a, b] = [await start('Cart', dirs[0]), await start('Server', dirs[0])], c = await start('Posts', dirs[1])
    const tabs = () => p.eval(`return [...document.querySelectorAll('.tab [role=tab]')].map(t=>t.innerText.trim()+(t.ariaSelected==='true'?'*':''))`)
    await p.eval(`document.querySelector('[data-session="${a}"]').click()`)
    await until('all tabs', async () => (await tabs()).join() === 'Cart*,Server,Posts')
    assert.equal(await p.eval(`return [...document.querySelectorAll('.tabs .of')].map(s=>s.innerText).join()`), 'shop,blog')
    await p.eval(`document.querySelectorAll('.tab [role=tab]')[1].click()`)
    await until('the second tab', async () => (await tabs()).join() === 'Cart,Server*,Posts')
    await until('its terminal', () => p.eval(`return /Server/.test(window.shellbayTerminal?.buffer.active.getLine(0)?.translateToString())`))
    await sleep(300); await p.shot(path.join(shots, 'tabs.png'))
    const go = (name) => p.eval(`[...document.querySelectorAll('[data-session]')].find(b=>b.innerText.includes('${name}')).click()`)
    await go('Posts'); await until('the one of blog', async () => (await tabs()).join() === 'Cart,Server,Posts*')
    await sleep(300); await p.shot(path.join(shots, 'tabs-projects.png'))
    await go('Server'); await until('shop, where it was left', async () => (await tabs()).join() === 'Cart,Server*,Posts')
    assert.match(await p.eval(`return document.querySelector('.address').innerText`), /shop/)
    await p.eval(`document.querySelector('[role=tablist] [aria-label="Close Server"]').click()`)
    await until('the one beside it, in the same project', async () => (await tabs()).join() === 'Cart*,Posts')
    // more than fit
    assert.equal(await p.eval(`return document.querySelectorAll('.turn').length`), 0)
    for (let n = 1; n < 15; n++) await p.eval(`await bay.ask('create',{command:'ping -n 90 127.0.0.1',cwd:${JSON.stringify(dirs[0])}})`)
    const arrows = () => p.eval(`return [...document.querySelectorAll('.turn')].map(b=>!b.disabled).join()`)
    await until('more on the right', async () => (await arrows()) === 'false,true')
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.bar .add, .bar .turn')].map(b=>{const r=b.getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height)})`), ['28x28', '28x28', '28x28'], 'they keep their size')
    await p.shot(path.join(shots, 'tabs-many.png'))
    for (let n = 0; n < 9 && (await arrows()).endsWith('true'); n++) { await p.eval(`document.querySelectorAll('.turn')[1].click()`); await sleep(600) }
    await until('the end', async () => (await arrows()) === 'true,false')
    await p.eval(`document.querySelector('[role=tablist] ~ [aria-label="New session in shop"]').click()`)
    await until('the new session box', () => p.eval(`return document.querySelector('#folder')?.value.endsWith('shop')`))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
