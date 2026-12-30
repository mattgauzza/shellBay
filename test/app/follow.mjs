import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots')

test('a tab is shown whole, the list moves to its project, and a project opens by a click anywhere on its line', async () => {
  const home = newHome(), q = JSON.stringify, names = Array.from({ length: 9 }, (_, i) => `project-${i + 1}`)
  for (const n of names) fs.mkdirSync(path.join(home, n, '.git'), { recursive: true })
  const app = await launch(home)
  try {
    const p = await app.page()
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 640, deviceScaleFactor: 1, mobile: false })
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`for(const cwd of ${q(names.map((n) => path.join(home, n)))})for(const n of [1,2])await bay.ask('create',{command:'ping -n 170 127.0.0.1',cwd})`)
    await until('all of them', () => p.eval(`return document.querySelectorAll('.tab').length===18&&document.querySelectorAll('[data-session]').length===18`), 40_000)
    const whole = () => p.eval(`const s=document.querySelector('.tabs').getBoundingClientRect(),t=document.querySelector('.tab.on, .lead.here').getBoundingClientRect();return t.left>=s.left-1&&t.right<=s.right+1`)
    const inList = () => p.eval(`const n=document.querySelector('aside nav').getBoundingClientRect(),i=document.querySelector('aside [data-session][aria-current=true]'),h=i.closest('[data-key]').querySelector('header');return [i,h].every(e=>{const r=e.getBoundingClientRect();return r.top>=n.top-1&&r.bottom<=n.bottom+1})`)
    for (const at of [17, 0, 9, 16, 4]) {
      await p.eval(`document.querySelectorAll('.tab [role=tab]')[${at}].click()`)
      await until(`tab ${at} to be whole`, whole)
      await until(`its project in the list`, inList)
    }
    // room to drag the window by. Windows also counts what is scrolled out of sight
    const room = await p.eval(`const a=document.querySelector('.bar .add').getBoundingClientRect(),b=document.querySelector('.title-tools').getBoundingClientRect(),g=document.querySelector('.grip').getBoundingClientRect(),over=[...document.querySelectorAll('.bar *')].filter(e=>{const r=e.getBoundingClientRect();return getComputedStyle(e).webkitAppRegion==='no-drag'&&r.right>a.right+1&&r.left<b.left-1&&r.width>0});return {wide:g.width,over:over.map(e=>e.tagName+'.'+e.className+' '+e.innerText)}`)
    assert.ok(room.wide >= 70 && !room.over.length, JSON.stringify(room))
    // the one on screen, after the person scrolled both away
    // a project that moves in the list meanwhile brings it back in sight, as it should, and then it is scrolled away again
    await until('both out of sight', async () => { await p.eval(`document.querySelector('.tabs').scrollLeft=9999;document.querySelector('aside nav').scrollTop=9999`); await sleep(300); return !(await whole()) && !(await inList()) })
    await p.eval(`document.querySelector('.tab.on [role=tab]').click()`)
    await until('both back', async () => (await whole()) && (await inList()))
    await p.shot(path.join(shots, 'follow.png'))

    // a click at the far end of a project's line, with a hand that moves a little
    const at = await p.eval(`const h=document.querySelector('[data-session][aria-current=true]').closest('[data-key]').querySelector('header'),r=h.querySelector('.project').getBoundingClientRect();return {x:r.right-6,y:r.top+r.height/2,name:h.parentElement.dataset.project,width:r.width}`)
    assert.ok(at.width > 150, 'the whole line takes the click')
    const mouse = (type, x, y) => p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
    await mouse('mousePressed', at.x, at.y); await mouse('mouseReleased', at.x, at.y)
    await until('its page', () => p.eval(`const t=[...document.querySelectorAll('[role=tab][aria-selected=true]')];return t.length===1&&t[0].innerText.trim()===${q(at.name)}&&!document.querySelector('.tab.on')&&!!document.querySelector('.project-page:not([hidden])')`))
    await until('its tab to be whole', whole)
    assert.equal(await p.eval(`return document.querySelector('aside .project[aria-current=page]').innerText`), at.name)
    await p.shot(path.join(shots, 'follow-project.png'))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
