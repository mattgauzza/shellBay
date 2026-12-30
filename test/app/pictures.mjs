import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const ID = '00000009-0000-4000-8000-000000000000'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC', 'base64')

test('A picture sent from any folder still shows as a picture when the chat is read back', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a'), bin = path.join(home, 'bin')
  for (const d of [shop, folder, bin, path.join(home, 'Downloads'), path.join(home, 'My Screenshots')]) fs.mkdirSync(d, { recursive: true })
  const one = path.join(home, 'Downloads', 'file.png'), two = path.join(home, 'My Screenshots', 'Screenshot 1.png'), u = (f) => f.replaceAll('\\', '/')
  fs.writeFileSync(one, PNG); fs.writeFileSync(two, PNG)
  fs.writeFileSync(path.join(bin, 'claude.cmd'), '@echo off\r\necho pretend claude\r\nping -n 120 127.0.0.1 >nul\r\n')
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  const lines = [
    { type: 'user', entrypoint: 'cli', cwd: shop, message: { content: `leave it as is for now \n\n\n@${u(one)} \ncan you look into this error?` } },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Looking.' }] } },
    // sent while it worked
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: `@"${u(two)}"  still have this` } },
    { type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'Found it.' }] } }
  ]
  fs.writeFileSync(path.join(folder, `${ID}.jsonl`), lines.map((l, i) => JSON.stringify({ timestamp: new Date(Date.now() - 3_600_000 + i * 120_000).toISOString(), ...l })).join('\n') + '\n')
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:${q(`& '${path.join(bin, 'claude.cmd')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Pictures'})`)
    await p.eval(`document.querySelector('[data-session]').click()`)
    await until('the Chat button', () => p.eval(`const b=[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Chat');b?.click();return !!b`))
    const yours = () => p.eval(`return [...document.querySelectorAll('article.you')].map(a=>[a.querySelectorAll('.sent-pictures img').length,a.querySelector('.picture-tag')?.innerText,a.querySelector('.asis')?.innerText.includes('.png')])`)
    await until('both pictures', async () => { const y = await yours(); return y.length === 2 && y.every((x) => x[0] === 1) }).catch(async (e) => { throw new Error(`${e.message}: ${q(await yours())}`) })
    assert.deepEqual(await yours(), [[1, 'Image 1', false], [1, 'Image 1', false]], 'a thumbnail and a tag, and no path')
    await p.shot(path.join(shots, 'pictures.png'))
    p.close()
  } finally { await endKeeper(home); app.killTree() }
})
