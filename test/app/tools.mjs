import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots'), id = (n) => `0000000${n}-0000-4000-8000-000000000000`

test('a project is found by typing, and the bell keeps what happened meanwhile', async () => {
  const home = newHome(), work = path.join(home, 'work'), at = (n) => path.join(work, n)
  for (const d of ['shop', 'shop-admin', 'weather', 'gone']) fs.mkdirSync(at(d), { recursive: true })
  for (const d of ['x', 'p', 'c/projects/a']) fs.mkdirSync(path.join(home, d), { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  for (const [i, d] of ['shop', 'shop-admin', 'weather', 'gone'].entries()) fs.writeFileSync(path.join(home, 'c/projects/a', `${id(i + 1)}.jsonl`), JSON.stringify({ type: 'user', entrypoint: 'cli', cwd: at(d), timestamp: new Date(Date.now() - i * 60_000).toISOString(), message: { content: `Work on ${d}` } }) + '\n')
  fs.rmdirSync(at('gone'))
  const app = await launch(home)
  try {
    const p = await app.page(), options = () => p.eval(`return [...document.querySelectorAll('#projects li b')].map(b=>b.innerText)`)
    const folder = () => p.eval(`return document.querySelector('.picker .path')?.innerText`), press = async (...l) => { for (const k of l) await p.key(k) }
    await until('the window', async () => /Start a session/.test(await p.text()))
    await until('the projects to be read', async () => (await p.eval(`return (await bay.projects()).map(p=>p.name)`)).length === 3)
    await press('Ctrl+Shift+N')
    await until('the box', () => p.eval(`return !!document.querySelector('#folder')`))
    await p.eval(`document.querySelector('#folder').focus()`)
    await press('ArrowDown')
    await until('all of them, the latest first', async () => (await options()).join() === 'shop,shop-admin,weather,New project')
    await sleep(300); await p.shot(path.join(shots, 'picker.png'))
    await p.type('adm')
    await until('only what fits', async () => (await options()).join() === 'shop-admin,New project')
    await press('Enter')
    await until('its folder', async () => await folder() === at('shop-admin'))
    assert.ok(await p.eval(`return !!document.querySelector('dialog')`), 'Enter in the list must not start anything')
    await press('ArrowDown'); await p.type('wea'); await press('Escape')
    assert.deepEqual([await options(), await folder()], [[], at('shop-admin')], 'Escape only closes the list')
    assert.ok(await p.eval(`return !!document.querySelector('dialog')`))
    await press('ArrowDown', 'ArrowUp')
    assert.equal(await p.eval(`return document.querySelector('#projects [aria-selected=true] b').innerText`), 'New project')
    await press('Escape', 'Escape')
    await until('the box to close', () => p.eval(`return !document.querySelector('dialog')`))

    // one fails while another is on screen
    const count = () => p.eval(`return document.querySelector('.bell i')?.innerText ?? ''`)
    const [bad, good] = await p.eval(`const a=[];for(const [command,cwd] of ${JSON.stringify([['node -e "setTimeout(()=>process.exit(3),2500)"', at('shop')], ['ping -n 60 127.0.0.1', at('weather')]])})a.push((await bay.ask('create',{command,cwd})).id);return a`)
    await until('both', () => p.eval(`return document.querySelectorAll('[data-session]').length===2`))
    await p.eval(`document.querySelector('[data-session="${good}"]').click()`)
    await until('the bell', async () => await count() === '1')
    await p.eval(`document.querySelector('.bell .tool').click()`)
    await until('the list', async () => /Ended with code 3[\s\S]*shop/.test(await p.eval(`return document.querySelector('.news')?.innerText ?? ''`)))
    await sleep(300); await p.shot(path.join(shots, 'bell.png'))
    await p.eval(`document.querySelector('.news .unread').click()`)
    await until('the session', () => p.eval(`return document.querySelector('[data-session="${bad}"]').getAttribute('aria-current')==='true'`))
    assert.deepEqual([await count(), await p.eval(`return !!document.querySelector('.news')`)], ['', false])

    // a new version is news too, once for each version
    const offer = (version) => p.eval(`shellbayHear({t:'update',version:'${version}'})`), listed = () => p.eval(`return [...document.querySelectorAll('.news div button')].map(b=>b.innerText).filter(t=>/^shellBay /.test(t))`)
    const bell = () => p.eval(`document.querySelector('.bell .tool').click()`)
    await p.eval(`window.installs=0;bay.installUpdate=()=>{window.installs++}`)
    await offer('99.0.0'); await until('the bell', async () => await count() === '1')
    await bell(); assert.match((await listed()).join(), /^shellBay 99\.0\.0 is ready\s+now\s+Click to update\. Your sessions keep running\.$/)
    await sleep(300); await p.shot(path.join(shots, 'bell-update.png'))
    await bell(); await offer('99.0.0'); await sleep(300)
    assert.equal(await count(), '', 'it was told already')
    const again = async () => { await p.eval(`window.old=1;setTimeout(()=>location.reload(),50)`); await until('the window again', () => p.eval(`return !window.old&&document.querySelectorAll('[data-session]').length===2`)) }
    await again(); await offer('99.0.0'); await sleep(300)
    assert.equal(await count(), '', 'nor when the window opens again')
    await bell(); assert.equal((await listed()).length, 1); await bell()
    await p.eval(`localStorage.setItem('news-version','0.0.1 99.0.0')`); await again(); await sleep(300)
    await bell(); assert.deepEqual(await listed(), [], 'it is installed'); await bell()
    await p.eval(`window.installs=0;bay.installUpdate=()=>{window.installs++}`)
    await offer('99.0.1'); await until('the next one', async () => await count() === '1')
    await bell(); assert.equal((await listed()).length, 1, 'only the newest is offered')
    await p.eval(`[...document.querySelectorAll('.news div button')].find(b=>/^shellBay/.test(b.innerText)).click()`)
    assert.equal(await p.eval(`return window.installs`), 1)

    // the panel on the right is as wide as someone wants it
    const wide = () => p.eval(`return document.querySelector('.files')?.offsetWidth ?? 0`)
    const drag = (by) => p.eval(`const e=document.querySelector('.files .edge'),r=e.getBoundingClientRect(),x=r.left+3,y=r.top+200,f=(t,x)=>new PointerEvent(t,{pointerId:1,clientX:x,clientY:y,bubbles:true});e.setPointerCapture=()=>{};e.dispatchEvent(f('pointerdown',x));e.dispatchEvent(f('pointermove',x+(${by})));await new Promise(r=>setTimeout(r,100));e.dispatchEvent(f('lostpointercapture',x))`)
    const was = await wide()
    await drag(-150)
    await until('it to be wider', async () => Math.abs(await wide() - was - 150) < 8)
    await sleep(300); await p.shot(path.join(shots, 'files-wide.png'))
    await drag(5000)
    await until('it to be shut', async () => await wide() === 0)
    await p.eval(`document.querySelector('.show-files').click()`)
    await until('it back as it was', async () => Math.abs(await wide() - was - 150) < 8)

    await p.eval(`document.querySelector('[aria-label="Support shellBay"]').click()`)
    await until('the note', async () => /no subscription[\s\S]*Thanks, Matt[\s\S]*Donate on Ko-fi/.test(await p.eval(`return document.querySelector('dialog')?.innerText ?? ''`)))
    await sleep(300); await p.shot(path.join(shots, 'support.png'))
    await press('Escape')
    await until('it to close', () => p.eval(`return !document.querySelector('dialog')`))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
