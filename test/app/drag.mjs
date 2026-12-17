import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), ID = '00000001-0000-4000-8000-000000000000'

test('a dragged terminal continues its chat here, and a separate window can be put back', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), chats = path.join(home, 'c', 'projects', 'a')
  fs.mkdirSync(shop); fs.mkdirSync(chats, { recursive: true })
  fs.writeFileSync(path.join(chats, `${ID}.jsonl`), [{ type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'hi' } }, { type: 'ai-title', aiTitle: 'Cart total' }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const app = await launch(home)
  try {
    const p = await app.page(), main = { send: (m) => p.eval(`shellbayHear(${JSON.stringify(m)})`) }, titles = () => p.eval(`return [...document.querySelectorAll('[data-session] b')].map(b=>b.innerText)`)
    await until('the window', async () => /Cart total/.test(await p.text()))
    await main.send({ t: 'drag', x: 100, title: '✳ Cart total' })
    await until('the place to drop it', async () => /Drop here to continue/.test(await p.text()))
    await p.shot(path.join(shots, 'drop.png'))
    await main.send({ t: 'drag', x: null })
    await until('it to go', async () => !/Drop here/.test(await p.text()))
    await main.send({ t: 'drop', x: 900, title: '✳ Cart total' }); await sleep(800)
    assert.deepEqual(await titles(), [], 'only the list takes it')
    await main.send({ t: 'drop', x: 100, title: 'PowerShell' })
    await until('the question', async () => /What is in that terminal/.test(await p.text()))
    await p.shot(path.join(shots, 'which.png')); await p.key('Escape')
    await main.send({ t: 'drop', x: 100, title: '✳ Cart total' })
    await until('the chat', async () => (await titles()).includes('Cart total'))

    const id = await p.eval(`return document.querySelector('[data-session]').dataset.session`)
    await p.eval(`bay.popOut('${id}')`)
    await until('two windows', async () => (await app.pages()).length === 2)
    await main.send({ t: 'drop', x: 100, title: '', own: `session=${id}` })
    await until('one window', async () => (await app.pages()).length === 1)
    // by its tab, and onto the tabs
    await p.eval(`bay.popOut('${id}')`)
    const alone = await app.page((t) => t.url.includes('session='))
    await until('its tab', () => alone.eval(`return !!document.querySelector('.tab [role=tab]')`))
    assert.equal(await alone.eval(`return getComputedStyle(document.querySelector('.tab [role=tab]')).webkitAppRegion`), 'drag')
    alone.close()
    await main.send({ t: 'drag', x: 900, y: 300, title: '', own: `session=${id}` })
    await until('both places', async () => /Or here[\s\S]*Drop here to put it back/.test(await p.text()))
    assert.equal(await p.eval(`return document.querySelectorAll('.zone.inside').length`), 0)
    await main.send({ t: 'drag', x: 900, y: 20, title: '', own: `session=${id}` })
    await until('them to light up', async () => (await p.eval(`return document.querySelectorAll('.zone.inside').length`)) === 2)
    await p.shot(path.join(shots, 'drop-back.png'))
    await main.send({ t: 'drop', x: 900, y: 20, title: '', own: `session=${id}` })
    await until('one window again', async () => (await app.pages()).length === 1)
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})

test('the app can ask Windows about the mouse', async () => {
  const home = newHome(), app = await launch(home)
  try {
    const p = await app.page(); await until('the window', async () => /Start a session/.test(await p.text())); p.close()
    assert.equal(fs.existsSync(path.join(home, 'app.log')) ? fs.readFileSync(path.join(home, 'app.log'), 'utf8') : '', '')
  } finally { app.killTree(); await endKeeper(home) }
})
