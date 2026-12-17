import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { EXE, endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots')

test('a folder opened from Explorer shows its project, or starts a session in it', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), inside = path.join(shop, 'src'), site = path.join(home, 'site')
  for (const d of [path.join(shop, '.git'), inside, site, path.join(home, 'c'), path.join(home, 'x'), path.join(home, 'p')]) fs.mkdirSync(d, { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const app = await launch(home)
  // what Explorer runs: a second copy, which hands the folder over and ends
  const open = (folder) => execFileSync(EXE, ['--open', folder], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_QUIET: '1', SHELLBAY_HISTORY: '0' } })
  try {
    const p = await app.page(), field = () => p.eval(`return [...document.querySelectorAll('dialog .path')].map(i=>i.innerText)`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    open(shop)
    await until('the folder to be filled in', async () => (await field()).includes(shop))
    open(site)
    await until('the other folder', async () => (await field()).includes(site))
    await p.key('Escape')
    const ids = await p.eval(`const a=[];for(const cwd of ${JSON.stringify([shop, site])})a.push((await bay.ask('create',{command:'ping -n 60 127.0.0.1',cwd})).id);return a`)
    await until('both', () => p.eval(`return document.querySelectorAll('[data-session]').length===2`))
    const current = () => p.eval(`return document.querySelector('[data-session][aria-current=true]')?.dataset.session`)
    for (const [folder, id] of [[site, ids[1]], [inside, ids[0]], [site, ids[1]]]) { open(folder); await until(`the session of ${folder}`, async () => await current() === id) }
    assert.deepEqual(await field(), [], 'no dialog for a project that runs')

    // the sea while a program has not said anything
    const quiet = await p.eval(`return (await bay.ask('create',{command:'node -e "setTimeout(()=>console.log(String(6*7)),9000)"',cwd:${JSON.stringify(site)}})).id`)
    await p.eval(`document.querySelector('[data-session="${quiet}"]').click()`)
    await until('the sea', () => p.eval(`return !!document.querySelector('.waves')`))
    const look = () => p.eval(`return document.querySelector('.waves').toDataURL().length+document.querySelector('.waves').toDataURL().slice(-2000)`)
    await sleep(1500); const a = await look(); await p.shot(path.join(shots, 'waves-1.png'))
    await sleep(1200); assert.notEqual(await look(), a, 'it moves'); await p.shot(path.join(shots, 'waves-2.png'))
    await until('it to make room for the terminal', () => p.eval(`return !document.querySelector('.waves')`))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
