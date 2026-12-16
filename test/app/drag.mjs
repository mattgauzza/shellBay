import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), ID = '00000001-0000-4000-8000-000000000000'

/** Speaks to the app's main process, to stand in for Windows reporting a dragged window. */
async function mainProcess(port) {
  const [t] = await until('the main process', () => fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => null))
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r })
  return { send: (m, own = false) => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(process.execPath)('electron');BrowserWindow.getAllWindows().find(w=>/index.html$/.test(w.webContents.getURL())).webContents.send('event',${JSON.stringify(m)})})()` } })), close: () => ws.close() }
}

test('a dragged terminal continues its chat here, and a separate window can be put back', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), chats = path.join(home, 'c', 'projects', 'a')
  fs.mkdirSync(shop); fs.mkdirSync(chats, { recursive: true })
  fs.writeFileSync(path.join(chats, `${ID}.jsonl`), [{ type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'hi' } }, { type: 'ai-title', aiTitle: 'Cart total' }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const port = 20_000 + Math.floor(Math.random() * 20_000), app = await launch(home, undefined, [`--inspect=127.0.0.1:${port}`, path.join(import.meta.dirname, '../..')])
  try {
    const p = await app.page(), main = await mainProcess(port), titles = () => p.eval(`return [...document.querySelectorAll('[data-session] b')].map(b=>b.innerText)`)
    await until('the window', async () => /Cart total/.test(await p.text()))
    main.send({ t: 'drag', x: 100, title: '✳ Cart total' })
    await until('the place to drop it', async () => /Drop here to continue/.test(await p.text()))
    await p.shot(path.join(shots, 'drop.png'))
    main.send({ t: 'drag', x: null })
    await until('it to go', async () => !/Drop here/.test(await p.text()))
    main.send({ t: 'drop', x: 900, title: '✳ Cart total' }); await sleep(800)
    assert.deepEqual(await titles(), [], 'only the list takes it')
    main.send({ t: 'drop', x: 100, title: 'PowerShell' })
    await until('the question', async () => /What is in that terminal/.test(await p.text()))
    await p.shot(path.join(shots, 'which.png')); await p.key('Escape')
    main.send({ t: 'drop', x: 100, title: '✳ Cart total' })
    await until('the chat', async () => (await titles()).includes('Cart total'))

    const id = await p.eval(`return document.querySelector('[data-session]').dataset.session`)
    await p.eval(`bay.popOut('${id}')`)
    await until('two windows', async () => (await app.pages()).length === 2)
    main.send({ t: 'drop', x: 100, title: '', own: `session=${id}` })
    await until('one window', async () => (await app.pages()).length === 1)
    main.close(); p.close()
  } finally { app.killTree(); await endKeeper(home) }
})

test('the app can ask Windows about the mouse', async () => {
  const home = newHome(), app = await launch(home, process.env.APP_EXE, process.env.APP_EXE ? [] : undefined)
  try {
    const p = await app.page(); await until('the window', async () => /Start a session/.test(await p.text())); p.close()
    assert.equal(fs.existsSync(path.join(home, 'app.log')) ? fs.readFileSync(path.join(home, 'app.log'), 'utf8') : '', '')
  } finally { app.killTree(); await endKeeper(home) }
})
