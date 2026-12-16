import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const STAY = (s) => `node -e "process.stdout.write(${s});setInterval(()=>{},1000)"`

test('search, closing, undo, renaming and moving to its own window', async () => {
  const home = newHome(), app = await launch(home)
  try {
    const p = await app.page(), cwd = home
    await until('the window', async () => /Start a session/.test(await p.text()))
    const start = (command) => p.eval(`return (await bay.ask('create',{command:${JSON.stringify(command)},cwd:${JSON.stringify(cwd)}})).id`)
    const one = await start(STAY(`'first one'`)), two = await start(STAY(`'second one'`))
    const list = () => p.eval(`return [...document.querySelectorAll('[data-session]')].map(e=>e.dataset.session)`)
    await until('both', async () => (await list()).length === 2)
    await p.eval(`document.querySelector('[data-session="${one}"]').click()`)
    await p.key('Ctrl+k'); await until('search', () => p.eval(`return !!document.querySelector('.search:not([hidden])')`))
    await p.type('second'); await sleep(150); await p.shot(path.join(shots, 'search.png')); await p.key('Enter')
    await until('the second session', () => p.eval(`return document.querySelector('[aria-current=true]')?.dataset.session==='${two}'`))
    await p.key('Ctrl+Shift+W'); await until('one left', async () => (await list()).length === 1)
    await p.key('Ctrl+Shift+T'); await until('it back', async () => (await list()).length === 2)
    await until('its terminal to take the keyboard', () => p.eval(`return !!document.activeElement.closest('.term') && document.querySelector('[aria-current=true]').dataset.session==='${two}'`))
    await p.eval(`document.querySelector('[data-session="${two}"]').focus()`); await p.key('F2')
    await until('the name box', () => p.eval(`return document.activeElement.className==='rename'`))
    await p.eval(`document.activeElement.select()`); await p.type('Shop'); await p.key('Enter')
    await until('the new name', async () => /Shop/.test(await p.text()))
    await p.eval(`bay.popOut('${two}')`)
    const pop = await app.page((t) => t.url.includes('#'))
    await until('its own window', () => pop.eval(`const t=window.shellbayTerminal;return !!t&&/second one/.test(t.buffer.active.getLine(0).translateToString())`))
    await pop.shot(path.join(shots, 'popped.png'))
    await pop.eval(`document.querySelector('[aria-label="Close window"]').click()`)
    await until('it back in the main window', async () => (await app.pages()).length === 1)
    await p.eval(`document.querySelector('[data-session="${two}"]').click()`)
    await until('its output', () => p.eval(`return /second one/.test(window.shellbayTerminal?.buffer.active.getLine(0).translateToString())`))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})

test('printed text cannot use the clipboard, and links are checked', async () => {
  const home = newHome(), app = await launch(home)
  try {
    const p = await app.page()
    await until('the window', async () => /Start a session/.test(await p.text()))
    fs.writeFileSync(path.join(home, 'real.txt'), 'x')
    const id = await p.eval(`return (await bay.ask('create',{command:${JSON.stringify(STAY(`'\\x1b]52;c;aGFja2Vk\\x07real.txt ready'`))},cwd:${JSON.stringify(home)}})).id`)
    await p.eval(`document.querySelector('[data-session="${id}"]')?.click()`)
    const before = await p.eval('return await bay.paste()')
    await until('the output', () => p.eval(`return /ready/.test(window.shellbayTerminal?.buffer.active.getLine(0).translateToString())`))
    await sleep(300)
    assert.notEqual(await p.eval('return await bay.paste()'), 'hacked')
    assert.equal(await p.eval('return await bay.paste()'), before)
    assert.deepEqual(await p.eval(`return await bay.filesExist('${id}',['real.txt','missing.txt','\\\\\\\\server\\\\share\\\\x.txt'])`), [true, false, false])
    assert.equal(await p.eval(`return typeof require + typeof process + Object.keys(bay).includes('quit')`), 'undefinedundefinedfalse')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})

test('a project can have its own window, and closing it brings the project back', async () => {
  const home = newHome(), app = await launch(home)
  try {
    const p = await app.page(), shop = path.join(home, 'shop'), blog = path.join(home, 'blog')
    fs.mkdirSync(shop); fs.mkdirSync(blog)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const start = (page, command, cwd) => page.eval(`return (await bay.ask('create',{command:${JSON.stringify(command)},cwd:${JSON.stringify(cwd)}})).id`)
    const ids = (page) => page.eval(`return [...document.querySelectorAll('[data-session]')].map(e=>e.dataset.session)`)
    const a = await start(p, STAY(`'in shop'`), shop), b = await start(p, STAY(`'in blog'`), blog)
    await until('both', async () => (await ids(p)).length === 2)
    await p.eval(`document.querySelector('[aria-label="Move shop to its own window"]').click()`)
    const own = await app.page((t) => t.url.includes('project='))
    await until('only shop there', async () => (await ids(own)).join() === a)
    await until('only blog here', async () => (await ids(p)).join() === b)
    await until('its output', () => own.eval(`return /in shop/.test(window.shellbayTerminal?.buffer.active.getLine(0).translateToString())`))
    const more = await start(own, STAY(`'second'`), shop)
    await until('a new one in its own window', async () => (await ids(own)).join() === [a, more].join())
    await own.shot(path.join(shots, 'project.png')); await p.shot(path.join(shots, 'project-main.png'))
    await own.eval(`document.querySelector('[aria-label="Close window"]').click()`)
    await until('all back', async () => (await ids(p)).length === 3)
    await p.eval(`document.querySelector('[data-session="${a}"]').click()`)
    await until('the same output', () => p.eval(`return /in shop/.test(window.shellbayTerminal?.buffer.active.getLine(0).translateToString())`))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
