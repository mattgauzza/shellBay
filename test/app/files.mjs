import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), ID = '00000001-0000-4000-8000-000000000000'

test('the files panel follows the session on screen, and the list shows commands and addresses', async () => {
  const home = newHome(), shop = path.join(home, 'storefront'), chats = path.join(home, 'c', 'projects', 'a'), git = (...a) => execFileSync('git', ['-C', shop, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a])
  fs.mkdirSync(path.join(shop, 'src', 'cart'), { recursive: true }); fs.mkdirSync(chats, { recursive: true })
  const total = path.join(shop, 'src', 'cart', 'total.ts'), seen = path.join(shop, 'src', 'cart', 'Total.tsx')
  fs.writeFileSync(total, 'a\nb\n'); fs.writeFileSync(path.join(shop, 'src', 'validate.ts'), 'x\n')
  execFileSync('git', ['init', '-q', '-b', 'fix/cart-rounding', shop]); git('add', '-A'); git('commit', '-qm', 'one')
  const picture = path.join(home, 'new cart.png'); fs.writeFileSync(picture, 'x')
  fs.writeFileSync(total, 'a\nB\nc\n'); fs.writeFileSync(path.join(shop, 'notes.md'), 'one\ntwo\n')
  const tool = (name, file_path) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: { file_path } }] } })
  fs.writeFileSync(path.join(chats, `${ID}.jsonl`), [{ type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'hi' } }, { type: 'ai-title', aiTitle: 'Fix cart total' }, tool('Edit', total), { type: 'assistant', message: { content: [{ type: 'text', text: `Take a look at \`${picture}\`.` }] } }, tool('Read', path.join(shop, 'src', 'validate.ts'))].map((l) => JSON.stringify(l)).join('\n') + '\n')
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const app = await launch(home)
  try {
    const p = await app.page(), panel = () => p.eval(`return document.querySelector('.files')?.innerText ?? ''`)
    await until('the chat', async () => /Fix cart total/.test(await p.text()))
    await p.eval(`const c=[...document.querySelectorAll('aside .past-one')].find(b=>b.innerText.includes('Fix cart total'));c.click()`)
    await until('the panel', async () => /Editing[\s\S]*total\.ts/.test(await panel())).catch(async (e) => { throw new Error(`${e.message}, which showed: ${await panel()} ### ${await p.text()}`) })
    const text = await panel()
    assert.match(text, /To look at\s+new cart\.png/)
    assert.match(await p.eval(`return bay.view(document.querySelector('[data-session]').dataset.session,${JSON.stringify(total)})`), /cannot be opened/, 'code is not opened this way')
    assert.match(text, /Branch: fix\/cart-rounding/); assert.match(text, /Changes \+4 -1/); assert.match(text, /Review/); assert.match(text, /Read\s+validate\.ts/); assert.match(text, /Also changed in this folder\s+notes\.md/)
    const server = `node -e "console.log('http://localhost:5173/ up');setInterval(()=>{},1000)"`
    await p.eval(`await bay.ask('create',{command:${JSON.stringify(server)},cwd:${JSON.stringify(shop)}})`)
    await until('its address in the list', async () => /node -e[\s\S]*localhost:5173/.test(await p.eval(`return [...document.querySelectorAll('[data-session]')].at(-1).innerText`)))
    await p.shot(path.join(shots, 'files.png'))
    await p.eval(`document.querySelector('[aria-label="Hide files"]').click()`)
    await until('the panel to go', async () => (await panel()) === '')
    await p.eval(`document.querySelector('[aria-label="Files"]').click()`)
    await until('it back', async () => /fix\/cart-rounding/.test(await panel()))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
