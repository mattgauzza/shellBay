import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = path.resolve('out/shots')

test('a server that was left running is listed with its port and can be stopped', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), q = JSON.stringify
  fs.mkdirSync(path.join(shop, '.git'), { recursive: true })
  fs.writeFileSync(path.join(shop, 'bay-test-server.mjs'), `import http from 'node:http'\nlet n=0;setInterval(()=>console.log('tick '+ ++n),500)\nhttp.createServer((q,s)=>s.end('hi')).listen(0,'127.0.0.1')\nsetTimeout(()=>process.exit(),180000)`)
  execFileSync('powershell', ['-NoProfile', '-Command', `Start-Process node -ArgumentList bay-test-server.mjs -WindowStyle Hidden -WorkingDirectory '${shop}'`], { stdio: 'ignore', windowsHide: true })
  const app = await launch(home)
  try {
    const p = await app.page(), of = (s) => p.eval(`return document.querySelector(${q(s)})?.innerText ?? ''`)
    const press = (s, t) => p.eval(`const b=[...document.querySelectorAll(${q(s)})].find(b=>b.innerText.trim().startsWith(${q(t)}));if(!b)throw Error('no '+${q(t)});b.click()`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`const s=await bay.ask('create',{command:'ping -n 170 127.0.0.1',cwd:${q(shop)}});document.querySelector('[data-session="'+s.id+'"]')?.click()`)
    await until('it in the list', async () => /node bay-test-server\.mjs\s+In the background\s+Port \d+/.test(await of('aside nav')))
    await p.eval(`document.querySelector('[data-session]').click()`)
    // a click shows what it prints in a tab, from a console that nobody sees
    await press('aside .out-one', 'node bay-test-server.mjs')
    await until('what it prints', async () => /tick 1\n[\s\S]*tick \d/.test(await of('.prints'))).catch(async (e) => { throw new Error(`${e.message}: ${await of('.program-page')}`) })
    const ticks = async () => (await of('.prints')).split('\n').length, first = await ticks()
    await until('more of it', async () => (await ticks()) > first)
    assert.match(await p.eval(`return document.querySelector('.tab.on').innerText`), /node bay-test-server\.mjs/)
    await p.shot(path.join(shots, 'program.png'))
    await p.eval(`document.querySelector('[data-session]').click()`)
    await p.eval(`if(!document.querySelector('.files'))document.querySelector('[aria-label="Files"]').click()`)
    await press('.files .views button', 'Running')
    await until('it in the panel', async () => /Running 1[\s\S]*node bay-test-server\.mjs\s+Port \d+, (active|idle|idle for \d+ min), \d+ MB, started/.test(await of('.files')))
    assert.doesNotMatch(await of('.files'), /network/, 'only this PC can reach it')
    await p.shot(path.join(shots, 'programs-panel.png'))
    // a chat has one more of these
    assert.ok(await p.eval(`const v=document.querySelector('.files .views'),b=v.querySelector(':scope > button:not(.new-page)').cloneNode(true);b.innerText='Agents';v.prepend(b);const ok=v.scrollWidth<=v.clientWidth&&[...v.children].every(x=>x.scrollWidth<=x.clientWidth+1);b.remove();return ok`), 'four of them fit')
    const port = Number((await of('.files')).match(/Port (\d+)/)[1])
    assert.equal(await p.eval(`return bay.portAddress('127.0.0.1',${port})`), `http://127.0.0.1:${port}`)
    await press('aside .project', 'shop')
    await until('it on the page of the project', async () => /Running in the background\s+node bay-test-server\.mjs/.test(await of('.project-page')))
    await p.shot(path.join(shots, 'programs-project.png'))
    await press('.project-page .program button', 'Stop')
    await press('.project-page .program button', 'Stop it now')
    await until('it to be gone', async () => !/bay-test-server\.mjs/.test(await of('aside nav') + await of('.project-page'))).catch(async (e) => { throw new Error(`${e.message}: ${await of('aside nav')} ### ${await of('.project-page')} ### ${await of('.toast')}`) })
    // its tab keeps what was printed last
    await p.eval(`[...document.querySelectorAll('[role=tab]')].find(t=>t.innerText.includes('bay-test-server.mjs')).click()`)
    await until('its tab to say so', async () => /It isn't running anymore[\s\S]*tick 1\n/.test(await of('.program-page')))
    assert.equal(await p.eval(`return bay.portAddress('127.0.0.1',${port})`), null)
    assert.match(await of('aside nav'), /ping/, 'the session goes on')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
