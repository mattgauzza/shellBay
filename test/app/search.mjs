import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

test('the search page stays where it was scrolled to while sessions change, and follows the arrow keys', async () => {
  const home = newHome(), app = await launch(home), q = JSON.stringify
  try {
    const p = await app.page()
    await until('the window', async () => /Start a session/.test(await p.text()))
    for (let n = 0; n < 14; n++) { const d = path.join(home, `project-${n}`); fs.mkdirSync(d); await p.eval(`await bay.ask('create',{command:'ping -n 170 127.0.0.1',cwd:${q(d)}})`) }
    await p.eval(`[...document.querySelectorAll('.menu button')].find(b=>b.innerText.includes('Search')).click()`)
    await until('every project', () => p.eval(`return document.querySelectorAll('#found [role=option]').length>=14`))
    const top = () => p.eval(`return document.querySelector('#found').scrollTop`), id = await p.eval(`return document.querySelector('[data-session]').dataset.session`)
    const rename = async (t) => { await p.eval(`await bay.ask('rename',{id:${q(id)},title:${q(t)}})`); await until('its new name', () => p.eval(`return document.querySelector('#found').innerText.includes(${q(t)})`)); await sleep(200) }
    const at = await p.eval(`const b=document.querySelectorAll('#found [role=option]')[1].getBoundingClientRect();return {x:b.left+60,y:b.top+b.height/2}`)
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at })
    await until('the one under the mouse', () => p.eval(`return document.querySelectorAll('#found [role=option]')[1].ariaSelected==='true'`))
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 })
    await p.eval(`document.querySelector('#found').scrollTop=400`); await sleep(200)
    const was = await top(); assert.ok(was > 200, `it can be scrolled: ${was}`)
    await rename('Changed while reading')
    assert.equal(await top(), was, 'it stays')
    await p.eval(`document.querySelector('.search input').focus()`)
    const seen = () => p.eval(`const b=document.querySelector('#found').getBoundingClientRect(),r=document.querySelector('#found [aria-selected=true]').getBoundingClientRect();return r.top>=b.top-1&&r.bottom<=b.bottom+1`)
    await p.key('ArrowDown'); await until('the one picked by a key', seen)
    for (let n = 0; n < 12; n++) await p.key('ArrowDown')
    await until('one further down', seen)
    const picked = () => p.eval(`const r=document.querySelector('#found [aria-selected=true]');return r.closest('.part').getAttribute('aria-label')`), mine = await picked()
    const fresh = path.join(home, 'another'); fs.mkdirSync(fresh); await p.eval(`await bay.ask('create',{command:'ping -n 170 127.0.0.1',cwd:${q(fresh)}})`)
    await until('a new project on top', () => p.eval(`return document.querySelector('#found .part').getAttribute('aria-label')==='another'`))
    assert.equal(await picked(), mine, 'the same one is still picked')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
