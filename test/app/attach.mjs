import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const ID = '00000003-0000-4000-8000-000000000000'

test('Pictures and files that are pasted or dropped stand as tags, and go to the agent in their place', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a'), log = path.join(folder, `${ID}.jsonl`), told = path.join(home, 'told.txt'), bin = path.join(home, 'bin')
  for (const d of [shop, folder, bin]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(told, ''); fs.writeFileSync(log, JSON.stringify({ timestamp: new Date().toISOString(), type: 'user', sessionId: ID, entrypoint: 'cli', cwd: shop, message: { content: 'Hello' } }) + '\n')
  fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${path.join(import.meta.dirname, 'pretend.mjs')}" "${log}" "${told}" %*\r\n`)
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1', SHELLBAY_SHELLS: '0' })
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify, field = () => p.eval(`return document.querySelector('.composer textarea').value`)
    // a picture from the screen has no file, and two pictures and a table can be dropped at once
    const give = (how, files) => p.eval(`const t=document.querySelector('.composer textarea');t.focus();t.setSelectionRange(t.value.length,t.value.length);const d=new DataTransfer();for(const [n,ty,x] of ${q(files)})d.items.add(new File([x],n,{type:ty}));${how === 'paste' ? `t.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))` : `window.dispatchEvent(new DragEvent('dragover',{dataTransfer:d,cancelable:true}));t.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}))`}`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:${q(`& '${path.join(bin, 'claude.cmd')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Pictures'})`)
    await p.eval(`document.querySelector('[data-session]').click()`)
    await until('its box', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;return !!b&&/fix the tests/.test(b.getLine(b.baseY+3)?.translateToString()??'')`))
    await p.eval(`[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Chat').click()`)
    await until('the box here', () => p.eval(`return !!document.querySelector('.composer textarea:not(:disabled)')`))
    await give('paste', [['image.png', 'image/png', 'first picture']])
    await until('its tag', async () => (await field()) === '[image 1] ')
    await p.type('this one')
    await give('paste', [['image.png', 'image/png', 'second picture']])
    await give('drop', [['sales.csv', 'text/csv', 'a,b'], ['shot.jpg', 'image/jpeg', 'third']])
    await until('every tag', async () => (await field()) === '[image 1] this one [image 2] [csv 1] [image 3] ', 9000).catch(async (e) => { throw new Error(e.message + ': ' + q(await field()) + ' ' + await p.eval(`return document.querySelector('.composer')?.innerText`)) })
    await p.type('compare them')
    await p.shot(path.join(shots, 'attach.png'))
    await p.key('Enter')
    await until('it to go', () => /compare them/.test(fs.readFileSync(told, 'utf8')), 15000)
    const said = fs.readFileSync(told, 'utf8').trim().split('\n'), kept = path.join(home, 'attached')
    const pictures = said.filter((l) => l.startsWith('[picture ')).map((l) => fs.readFileSync(l.slice(9, -1), 'utf8'))
    assert.deepEqual(pictures, ['first picture', 'second picture', 'third'])
    const text = JSON.parse(said.at(-1)), csv = /(\S+sales\.csv)/.exec(text)?.[1]
    assert.match(text, /^\[Image #1\] this one \[Image #2\]\s*\S+sales\.csv \[Image #3\] compare them$/)
    assert.equal(fs.readFileSync(csv.replace(/^@/, ''), 'utf8'), 'a,b'); assert.ok(csv.replace(/^@/, '').replaceAll('/', '\\').startsWith(kept))
    assert.equal(await field(), '')
    // the message shows its pictures, each once
    await until('its pictures', async () => (await p.eval(`return document.querySelectorAll('article.you .sent-pictures .picture').length`)) === 3, 15000)
    p.close()
  } catch (e) { e.message += '\n' + fs.readFileSync(told, 'utf8'); throw e } finally { app.killTree(); await endKeeper(home) }
})
