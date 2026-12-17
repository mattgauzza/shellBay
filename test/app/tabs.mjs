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

test('the tabs of a project are marked as one group, and closing its page closes them all', async () => {
  const home = newHome()
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_SHELLS: '0' })
  const app = await launch(home)
  try {
    const p = await app.page(), dirs = ['shop', 'blog'].map((n) => path.join(home, n))
    dirs.forEach((d) => fs.mkdirSync(d))
    await until('the window', async () => /Start a session/.test(await p.text()))
    const start = async (name, cwd) => { const id = await p.eval(`return (await bay.ask('create',{command:${JSON.stringify(STAY(name))},cwd:${JSON.stringify(cwd)}})).id`); await p.eval(`await bay.ask('rename',{id:'${id}',title:'${name}'})`) }
    for (const [name, dir] of [['Cart', dirs[0]], ['Server', dirs[0]], ['Posts', dirs[1]]]) await start(name, dir)
    const tabs = () => p.eval(`return [...document.querySelectorAll('.tab [role=tab]')].map(t=>t.innerText.trim()).join()`)
    const press = (label) => p.eval(`document.querySelector('[role=tablist] [aria-label="${label}"]').click()`)
    const name = (n) => p.eval(`[...document.querySelectorAll('.tabs .of')].find(b=>b.innerText.trim()==='${n}').click()`)
    await until('all tabs', async () => await tabs() === 'Cart,Server,Posts')
    // the line has one color for each project, and no gap inside one
    const lines = await p.eval(`return [...document.querySelectorAll('.tabs > *')].map(e=>{const r=e.getBoundingClientRect(),l=getComputedStyle(e,'::before');return {color:l.backgroundColor,height:l.height,left:r.left+parseFloat(l.left),right:r.right-parseFloat(l.right)}})`)
    assert.equal(lines.length, 5)
    assert.ok(lines.every((l) => l.height === '2px'), JSON.stringify(lines))
    assert.equal(new Set(lines.slice(0, 3).map((l) => l.color)).size, 1)
    assert.notEqual(lines[0].color, lines[3].color)
    assert.equal(lines[3].color, lines[4].color)
    for (const i of [1, 2, 4]) assert.ok(lines[i].left <= lines[i - 1].right + 0.5, `a gap before ${i}`)
    assert.ok(lines[3].left > lines[2].right + 3, 'room between two projects')
    await name('shop')
    await until('its page', () => p.eval(`return !!document.querySelector('[role=tablist] [aria-label="Close shop and its 2 tabs"]')`))
    await sleep(300); await p.shot(path.join(shots, 'tabs-group.png'))
    // programs that run are asked about first
    await press('Close shop and its 2 tabs')
    await until('the question', () => p.eval(`return /Close shop\\?/.test(document.querySelector('[role=dialog], dialog')?.innerText ?? '')`))
    await p.shot(path.join(shots, 'tabs-close-all.png'))
    await p.eval(`[...document.querySelectorAll('button')].find(b=>b.innerText==='Close all 2').click()`)
    await until('only the other project', async () => await tabs() === 'Posts')
    // a project that was closed is not the latest one
    const order = () => p.eval(`return [...document.querySelectorAll('aside nav [data-key]')].map(e=>e.querySelector('header').innerText.trim().split('\\n')[0]).join()`)
    await until('shop down the list', async () => /^blog,shop/.test(await order())).catch(async (e) => { throw new Error(`${e.message}: ${await order()}`) })
    assert.equal(await p.eval(`return document.querySelector('.tab [aria-selected=true]')?.innerText.trim()`), 'Posts')
    await p.eval(`[...document.querySelectorAll('.toast button')].find(b=>b.innerText==='Undo').click()`)
    await until('both again', async () => await tabs() === 'Cart,Server,Posts')
    // another project, closed with the middle button: what is on screen stays
    await until('the first tab, which undo shows', () => p.eval(`return document.querySelector('.tab [aria-selected=true]')?.innerText.trim()==='Cart'`))
    await p.eval(`document.querySelectorAll('.tab [role=tab]')[1].click()`)
    await until('the second tab', () => p.eval(`return document.querySelector('.tab [aria-selected=true]')?.innerText.trim()==='Server'`))
    await p.eval(`[...document.querySelectorAll('.lead')][1].dispatchEvent(new MouseEvent('auxclick',{button:1,bubbles:true}))`)
    await until('the question', () => p.eval(`return [...document.querySelectorAll('button')].some(b=>b.innerText==='Close it')`))
    await p.eval(`[...document.querySelectorAll('button')].find(b=>b.innerText==='Close it').click()`)
    await until('only shop', async () => await tabs() === 'Cart,Server')
    assert.equal(await p.eval(`return document.querySelector('.tab [aria-selected=true]')?.innerText.trim()`), 'Server')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
