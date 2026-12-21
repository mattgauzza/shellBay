import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const ID = '00000001-0000-4000-8000-000000000000'

test('A message gets commands, files and other sessions from a list, and a chat is forked', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a'), bin = path.join(home, 'bin'), log = path.join(folder, `${ID}.jsonl`), told = path.join(home, 'told.txt')
  for (const d of [path.join(shop, 'src', 'pay'), folder, bin]) fs.mkdirSync(d, { recursive: true })
  for (const f of ['readme.md', 'src/cart.ts', 'src/pay/card.ts']) fs.writeFileSync(path.join(shop, f), 'x')
  fs.writeFileSync(told, '')
  fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${path.join(import.meta.dirname, 'pretend.mjs')}" "${log}" "${told}" %*\r\n`)
  const before = process.env.PATH
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1', SHELLBAY_SHELLS: '0', PATH: `${bin};${before}` })
  const at = (s) => new Date(Date.now() - 3_600_000 + s * 1000).toISOString(), said = (s, type, text) => JSON.stringify({ timestamp: at(s), type, sessionId: ID, ...(type === 'user' && { entrypoint: 'cli', cwd: shop }), message: { content: type === 'user' ? text : [{ type: 'text', text }] } })
  const first = [said(1, 'user', 'Why is the total off?'), said(2, 'assistant', 'Each line was rounded first.'), said(3, 'user', 'And the tax?'), said(4, 'assistant', 'The tax is right.')].join('\n') + '\n'
  fs.writeFileSync(log, first)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify, got = () => fs.readFileSync(told, 'utf8')
    const field = () => p.eval(`return document.querySelector('.composer textarea').value`)
    const list = () => p.eval(`return [...document.querySelectorAll('.suggest [role=option]')].map(o=>o.querySelector('b').innerText)`), marked = () => p.eval(`return document.querySelector('.suggest [aria-selected=true] b')?.innerText`)
    const pick = (text) => p.eval(`const o=[...document.querySelectorAll('.suggest [role=option]')].find(o=>o.querySelector('b').innerText===${q(text)});if(!o)throw new Error('not in the list: '+${q(text)});o.click()`)
    const button = (name) => p.eval(`document.querySelector(${q(`[aria-label="${name}"]`)}).click()`)
    const clear = () => p.eval(`const t=document.querySelector('.composer textarea');t.focus();t.select();document.execCommand('delete')`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`const s=await bay.ask('create',{command:${q(`& '${path.join(bin, 'claude.cmd')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Cart total'});await bay.ask('create',{command:'claude',chatId:'00000002-0000-4000-8000-000000000000',cwd:${q(home)},title:'The painter'});return s.id`)
    await p.eval(`[...document.querySelectorAll('[data-session]')].find(b=>/Cart total/.test(b.innerText)).click()`)
    await until('its box', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;return !!b&&/fix the tests/.test(b.getLine(b.baseY+3)?.translateToString()??'')`))
    await p.eval(`[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Chat').click()`)
    await until('the messages', async () => /The tax is right/.test(await p.text()))

    // commands: its own, and those it says it has
    await p.type('/')
    await until('its skills', async () => (await list()).includes('/tidy-up'))
    const all = await list(); assert.ok(all[0] === 'Model' && all.includes('/usage') && all.filter((n) => n === '/compact').length === 1, all.join())
    await p.shot(path.join(shots, 'suggest-commands.png'))
    await p.type('tid'); await until('one left', async () => (await list()).join() === '/tidy-up')
    await p.key('Enter'); await until('its name', async () => (await field()) === '/tidy-up ')
    assert.deepEqual(await list(), []); assert.equal(got(), '', 'choosing sends nothing')
    await clear()

    // a page of the agent is shown here, and takes keys
    await p.type('/usage'); await until('the exact one', async () => (await marked()) === '/usage'); await p.key('Enter')
    await until('the page', () => p.eval(`return /\\[Usage\\][\\s\\S]*42% used/.test(document.querySelector('.agent-page pre')?.innerText??'')`))
    await p.shot(path.join(shots, 'suggest-usage.png'))
    await p.key('ArrowRight'); await until('the next tab', () => p.eval(`return /\\[Stats\\]/.test(document.querySelector('.agent-page pre').innerText)`))
    // what is pasted there goes to the agent, such as a code it asks for
    await p.eval(`const d=new DataTransfer();d.setData('text/plain','code-123');document.querySelector('.agent-page pre').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))`)
    await p.eval(`[...document.querySelectorAll('.agent-page button')].find(b=>b.innerText==='Close').click()`)
    await until('the box again', () => p.eval(`return !document.querySelector('.agent-page')`))
    await until('the pasted code in its box', () => p.eval(`const b=window.shellbayTerminal.buffer.active;return [...Array(20)].some((_,y)=>/> code-123/.test(b.getLine(b.baseY+y)?.translateToString()??''))`))
    await p.eval(`window.shellbayTerminal.input('\\x15')`)
    await until('its box empty again', () => p.eval(`const b=window.shellbayTerminal.buffer.active;return ![...Array(20)].some((_,y)=>/code-123/.test(b.getLine(b.baseY+y)?.translateToString()??''))`))
    await p.eval(`document.querySelector('.composer textarea').focus()`)
    await p.type('/context'); await p.key('Enter')
    await until('what it printed', () => p.eval(`return /^\\/context\\s+Context: 12% used\\n\\s*Skills: 3$/.test(document.querySelector('.went')?.innerText.trim()??'')`), 9000)
    // a skill is a message, and what a command printed stays in the chat after it
    await p.type('/review the cart'); await p.key('Enter')
    await until('the skill answered', () => p.eval(`return /\\/review the cart[\\s\\S]*Reviewed the cart/.test(document.querySelector('.reading-view').innerText)`), 9000)
    assert.ok(await p.eval(`return !/Sent \\/review/.test(document.querySelector('.reading-view').innerText)`), 'a skill is not a command')
    await until('the command still there', () => p.eval(`return [...document.querySelectorAll('.went')].some(w=>/^\\/context\\s+Context: 12% used/.test(w.innerText.trim()))`), 9000)

    // files, folders and sessions
    await p.type('look at @')
    await until('what is there', async () => (await list()).includes('readme.md'))
    assert.deepEqual(await list(), ['The painter', 'src', 'readme.md'])
    await p.shot(path.join(shots, 'suggest-files.png'))
    await p.type('sr'); await until('the folder', async () => (await marked()) === 'src'); await p.key('Tab')
    await until('what is in it', async () => (await list()).join() === 'pay,cart.ts')
    await p.key('ArrowDown'); await p.key('Enter')
    await until('the file', async () => (await field()) === 'look at @src/cart.ts ')
    await p.type('and @pain'); await until('the session', async () => (await marked()) === 'The painter'); await p.key('Enter')
    await until('what is said about it', async () => /cart\.ts and For background, there's a Claude session called "The painter"/.test(await field()))
    await p.type('@car'); await until('files again', async () => (await list()).includes('card.ts')); await p.key('Escape')
    await until('no list', async () => !(await list()).length); assert.match(await field(), /@car$/)
    await clear()

    // the plus, and how it asks before it acts
    await button('Add'); await until('the menu', async () => (await list()).includes('Permission mode'))
    await p.shot(path.join(shots, 'suggest-plus.png'))
    await pick('Permission mode'); await until('the modes', async () => (await list()).join() === 'Manual,Accept edits,Plan,Auto')
    await pick('Plan'); await button('Add')
    await until('that it is in it', () => p.eval(`return [...document.querySelectorAll('.suggest [role=option]')].some(o=>/Permission mode[\\s\\S]*Plan/.test(o.innerText))`))
    await p.key('Escape')

    // a copy up to the first answer
    assert.equal(await p.eval(`return document.querySelectorAll('[aria-label="Fork"]').length`), 3, 'the two answers and the one to the skill')
    await button('Fork')
    await until('the copy', async () => /Fork: Cart total/.test(await p.text()))
    const copy = fs.readdirSync(folder).find((f) => f !== `${ID}.jsonl`)
    const text = fs.readFileSync(path.join(folder, copy), 'utf8')
    assert.equal(text.trim().split('\n').length, 2); assert.ok(text.includes(path.basename(copy, '.jsonl')) && !text.includes(ID))
    assert.ok(fs.readFileSync(log, 'utf8').startsWith(first), 'the first one stays as it is')
    p.close()
  } catch (e) {
    const p = await app.page().catch(() => null)
    if (p) { await p.shot(path.join(shots, 'suggest-failed.png')); e.message += '\n' + await p.eval(`return document.querySelector('main').innerText`) + '\n' + fs.readFileSync(told, 'utf8') }
    throw e
  } finally { process.env.PATH = before; app.killTree(); await endKeeper(home) }
})
