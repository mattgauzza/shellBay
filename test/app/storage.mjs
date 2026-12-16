import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const id = (n) => `0000000${n}-0000-4000-8000-000000000000`, DAY = 86_400_000

test('Storage shows what is kept, trims after asking, moves, and a deleted chat comes back', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a'), file = (n) => path.join(folder, `${id(n)}.jsonl`)
  fs.mkdirSync(shop); fs.mkdirSync(folder, { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  const chat = (n, title, days) => fs.writeFileSync(file(n), [{ type: 'user', entrypoint: 'cli', cwd: shop, message: { content: `Say ${title}` } }, { type: 'ai-title', aiTitle: title }].map((l) => JSON.stringify({ timestamp: new Date(Date.now() - days * DAY).toISOString(), ...l })).join('\n') + '\n')
  chat(1, 'Old plan', 200); for (let n = 2; n < 9; n++) chat(n, `Chat ${n}`, n)
  const app = await launch(home)
  try {
    const p = await app.page(), main = () => p.eval(`return document.querySelector('main').innerText`)
    const click = (text, within = 'body') => p.eval(`const b=[...document.querySelectorAll(${JSON.stringify(`${within} button, ${within} label`)})].find(b=>b.innerText.trim().startsWith(${JSON.stringify(text)}));if(!b)throw new Error('no '+${JSON.stringify(text)});b.click()`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await click('Storage', 'aside')
    await until('what is kept', async () => /8 sessions since[\s\S]*Backup[\s\S]*were backed up[\s\S]*shop/.test(await main())).catch(async (e) => { throw new Error(`${e.message}, which showed: ${await main()}`) })
    await until('every copy', () => fs.readdirSync(path.join(home, 'copies', 'claude')).length === 8)
    await p.shot(path.join(shots, 'storage.png'))

    await click('90 days', '.storage')
    await until('the question', async () => /1 session can be trimmed[\s\S]*more than 90 days ago/.test(await main()))
    await p.shot(path.join(shots, 'storage-asks.png'))
    await click('Trim it'); await click('Trim', 'dialog')
    await until('it to be done', async () => /Trimmed 1 session/.test(await p.text()) && !/can be trimmed/.test(await main()))
    assert.equal(fs.existsSync(path.join(home, 'copies', 'claude', `${id(1)}.jsonl.zst`)), false)
    assert.ok(fs.existsSync(file(1)), 'Claude’s own file is not touched')

    const to = path.join(home, 'new place'); fs.mkdirSync(to)
    await p.eval(`await bay.history('move',{folder:${JSON.stringify(to)}})`)
    await until('the new folder', async () => (await main()).includes(path.join(to, 'shellBay history')), 20_000)
    await until('the old one to be gone', () => !fs.existsSync(path.join(home, 'history.db')) && !fs.existsSync(path.join(home, 'copies')))

    await click('History', 'aside')
    await until('the chats', async () => /Chat 2[\s\S]*Chat 8[\s\S]*Old plan/.test(await main()))
    await p.eval(`document.querySelector('[aria-label="Delete: Chat 3"]').click()`)
    await until('the question', () => p.eval(`return /own file is not touched/.test(document.querySelector('dialog')?.innerText)`))
    await click('Delete', 'dialog')
    await until('it to go', async () => !/Chat 3/.test(await main()))
    assert.ok(fs.existsSync(file(3)))

    const whole = fs.readFileSync(file(2)); fs.rmSync(file(2))
    await p.eval(`document.querySelector('.history .past[title]').click()`)
    await until('the chat to be put back', () => fs.existsSync(file(2)))
    assert.ok(fs.readFileSync(file(2)).subarray(0, whole.length).equals(whole))
    fs.rmSync(file(3))
    assert.equal(await p.eval(`return await bay.ask('create',{command:'claude',cwd:${JSON.stringify(shop)},chatId:'${id(3)}'}).then(()=>'ok',e=>e.code??e.message)`), 'ok', 'one the history does not know is left to Claude')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
