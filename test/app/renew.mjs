import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots')

test('after an update the older background is restarted from the title bar, and the chats go on', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), q = JSON.stringify, ID = '00000002-0000-4000-8000-000000000000'
  for (const d of [shop, path.join(home, 'c', 'projects', 'a')]) fs.mkdirSync(d, { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_KEEPER_VERSION: '0.2.6' })
  fs.writeFileSync(path.join(home, 'c', 'projects', 'a', `${ID}.jsonl`), JSON.stringify({ type: 'user', entrypoint: 'cli', cwd: shop, timestamp: new Date().toISOString(), message: { content: 'Why is the total off?' } }) + '\n')
  fs.writeFileSync(path.join(home, 'agent.mjs'), `console.log('SHELL ' + process.ppid + ' .'); setInterval(() => {}, 1000)`)
  fs.writeFileSync(path.join(home, 'claude.ps1'), `& node '${path.join(home, 'agent.mjs')}'\nexit $LASTEXITCODE`)
  const app = await launch(home)
  try {
    const p = await app.page(), screen = () => p.eval(`const b=window.shellbayTerminal?.buffer.active;let s='';if(b)for(let i=0;i<b.length;i++)s+=b.getLine(i).translateToString(true)+'\\n';return s`)
    const shell = async () => [...(await screen()).matchAll(/SHELL (\d+) \./g)].at(-1)?.[1]
    const keeper = () => JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`const s=await bay.ask('create',{command:${q(`& '${path.join(home, 'claude.ps1')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Cart total'});setTimeout(()=>document.querySelector('[data-session]').click(),200)`)
    const first = await until('it to run', shell, 40_000), was = keeper()
    await until('the button', () => p.eval(`return [...document.querySelectorAll('.titlebar button, header button')].some(b=>b.innerText.trim()==='Finish the update')`))
    await p.eval(`[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Finish the update').click()`)
    await until('the question', async () => /Restart the background\?[\s\S]*Cart total/.test(await p.eval(`return document.querySelector('dialog[open]')?.innerText ?? ''`)))
    await p.shot(path.join(shots, 'renew.png'))
    await sleep(15_000) // a chat that ran only a moment is not brought back
    await p.eval(`[...document.querySelectorAll('dialog[open] button')].find(b=>b.innerText.trim()==='Restart').click()`)
    await until('a new background', async () => { try { return keeper() !== was } catch { return false } }, 40_000)
    const second = await until('the chat to go on', async () => { const n = await shell(); return n && n !== first && n }, 60_000).catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await p.eval(`return [...document.querySelectorAll('[data-session]')].map(e=>e.innerText.replace(/\s+/g,' '))`).catch(x=>x.message))} ${(await p.text()).slice(0,600)}`) })
    assert.ok(second)
    process.env.SHELLBAY_KEEPER_VERSION = ''
    p.close()
  } finally { delete process.env.SHELLBAY_KEEPER_VERSION; app.killTree(); await endKeeper(home) }
})
