import { test } from 'node:test'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const id = (n) => `0000000${n}-0000-4000-8000-000000000000`

test('what was open in other terminals when the PC went off is offered again', async () => {
  const home = newHome(), claude = path.join(home, 'c'), chats = path.join(claude, 'projects', 'a'), open = path.join(claude, 'sessions')
  for (const d of [chats, open, path.join(home, 'shop'), path.join(home, 'site')]) fs.mkdirSync(d, { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const chat = (n, folder, title, asked) => fs.writeFileSync(path.join(chats, `${id(n)}.jsonl`), [{ type: 'user', entrypoint: 'cli', cwd: path.join(home, folder), message: { content: asked } }, { type: 'ai-title', aiTitle: title }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  chat(1, 'shop', 'Nightly import', 'Import all the orders and fix what fails'); chat(2, 'shop', 'Cart tax', 'Why is the tax wrong?'); chat(3, 'site', 'New footer', 'Make the footer smaller'); chat(4, 'site', 'Closed by hand', 'Thanks')
  // three programs stand in for Claude in other terminals
  const runs = [1, 2, 3].map(() => spawn('ping', ['-n', '300', '127.0.0.1'], { stdio: 'ignore' }))
  const list = (n, status, more = {}) => fs.writeFileSync(path.join(open, `${runs[n - 1].pid}.json`), JSON.stringify({ pid: runs[n - 1].pid, sessionId: id(n), status, entrypoint: 'cli', startedAt: Date.now(), updatedAt: Date.now(), ...more }))
  list(1, 'busy'); list(2, 'idle'); list(3, 'idle')
  // one that was left over from before Windows started, when shellBay did not run
  fs.writeFileSync(path.join(open, '4.json'), JSON.stringify({ pid: 4_000_000, sessionId: id(4), status: 'idle', entrypoint: 'cli', startedAt: 1000, updatedAt: 1000 }))
  let app = await launch(home)
  try {
    const kept = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'outside.json'), 'utf8')) } catch { return { open: [] } } }
    await until('them to be noted', () => kept().open.length === 3)
    // the power goes out
    app.killTree()
    for (const r of runs) r.kill()
    await sleep(500)
    app = await launch(home)
    const p = await app.page()
    await until('Home to ask', async () => /Reopen what you had open\?[\s\S]*4 sessions in 2 projects[\s\S]*Reopen all/.test(await p.eval(`return document.querySelector('.home')?.innerText ?? ''`)))
    await p.shot(path.join(shots, 'home-cut.png'))
    // the page of a project offers only its own, and the list on the side none
    assert.ok(!/you had open/.test(await p.eval(`return document.querySelector('aside').innerText`)))
    await p.eval(`[...document.querySelectorAll('.home .card h3 button')].find(b=>b.innerText==='site').click()`)
    await until('its own offer', async () => /Reopen what you had open here\?\s*\d sessions? stopped/.test(await p.eval(`return document.querySelector('.project-page')?.innerText ?? ''`)))
    await p.shot(path.join(shots, 'project-cut.png'))
    await p.eval(`[...document.querySelectorAll('aside button')].find(b=>b.innerText.trim()==='Home').click()`)
    await p.eval(`[...document.querySelectorAll('.home .was-open button')].find(b=>b.innerText==='Choose').click()`)
    const box = () => p.eval(`return document.querySelector('dialog')?.innerText??''`)
    await until('the list', async () => /4 sessions in 2 projects stopped[\s\S]*1 was still working[\s\S]*shop[\s\S]*Nightly import[\s\S]*Was working[\s\S]*site[\s\S]*New footer/.test(await box()))
    await p.shot(path.join(shots, 'cut.png'))
    // one project is left out, and then nothing at all is opened: a real Claude must not start here
    await p.eval(`[...document.querySelectorAll('dialog .check')].find(l=>l.innerText.trim()==='site').click()`)
    await until('two', async () => /Reopen 2/.test(await box()))
    await p.eval(`[...document.querySelectorAll('dialog button')].find(b=>b.innerText.includes('reopen any')).click()`)
    await until('the offer to go', async () => !/you had open/i.test(await p.text()))
    await until('it to be forgotten', () => kept().cut?.length === 0)
    p.close()
  } finally { for (const r of runs) r.kill(); app.killTree(); await endKeeper(home) }
})

test('a plain terminal comes back in its folder, with its command typed in and not run', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), ran = path.join(home, 'ran.txt')
  fs.mkdirSync(shop)
  for (const d of ['c', 'x', 'p']) fs.mkdirSync(path.join(home, d))
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  fs.writeFileSync(path.join(home, 'outside.json'), JSON.stringify({ open: [{ agent: 'shell', chatId: 'shell-4000000-5', working: true, pid: 4_000_000, began: 5, shell: ['PowerShell', shop, `Set-Content ${ran} yes`] }], cut: [] }))
  const app = await launch(home)
  try {
    const p = await app.page(), screen = () => p.eval(`const t=window.shellbayTerminal,b=t?.buffer.active;let s='';if(b)for(let i=0;i<b.length;i++)s+=b.getLine(i).translateToString(true);return s`)
    await until('the question', async () => /1 session in 1 project/.test(await p.text()))
    await p.eval(`[...document.querySelectorAll('.home button')].find(b=>b.innerText==='Reopen it').click()`)
    await until('the command', async () => /shop> ?Set-Content/.test(await screen())).catch(async (e) => { throw new Error(`${e.message}: ${await screen()}`) })
    await sleep(1500)
    if (fs.existsSync(ran)) throw new Error('it ran')
    await p.key('Enter')
    await until('it to run when asked', () => fs.existsSync(ran))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
