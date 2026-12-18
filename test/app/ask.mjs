import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')

test('A question goes to a website in a tab, which cannot reach shellBay', async () => {
  const home = newHome(), seen = []
  // a stand-in for ChatGPT and Gemini that tries what a website must not be able to do, and says what came of it
  const server = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x')
    if (u.pathname === '/got') { seen.push(`got ${u.searchParams.get('is')}`); return r.end() }
    if (u.pathname !== '/') { r.statusCode = 404; return r.end() }
    seen.push(`${u.searchParams.get('site')}: ${u.searchParams.get('q')}`)
    r.setHeader('content-type', 'text/html')
    r.end(`<body style="background:#fff;font:20px sans-serif"><h1>A website</h1><script>(async()=>{const t=window.__TAURI_INTERNALS__;let is='nothing to call';
      if(t)is=await Promise.race([t.invoke('ask',{name:'info',args:[]}).then(()=>'IT ANSWERED',()=>'refused'),new Promise(r=>setTimeout(r,3000,'no answer'))]);fetch('/got?is='+encodeURIComponent(is))})()</script>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  Object.assign(process.env, { SHELLBAY_SITE: `http://127.0.0.1:${server.address().port}/`, SHELLBAY_HISTORY: '0' })
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    assert.ok(!/Quick ask/.test(await p.text()), 'it is hidden for now')
    await p.eval(`localStorage.setItem('quick ask','1');setTimeout(()=>location.reload())`); await sleep(500)
    await until('it in the menu', async () => /Quick ask/.test(await p.text()))
    const calls = () => p.eval(`return window.sites`)
    await p.eval(`window.sites=[];const was=bay.site;try{bay.site=(...a)=>{window.sites.push(a);return was(...a)}}catch{}`)
    const item = (name) => p.eval(`[...document.querySelectorAll('button,[role=option]')].find(b=>b.innerText.trim().startsWith(${q(name)})).click()`)
    await item('Search')
    await until('the box', () => p.eval(`return !!document.querySelector('.search input')`))
    await p.eval(`const t=document.querySelector('.search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(t,'write a short thank you email');t.dispatchEvent(new Event('input',{bubbles:true}))`)
    await until('the offer', () => p.eval(`return /Ask ChatGPT/.test(document.querySelector('.search').innerText)`))
    await item('Ask ChatGPT')
    await until('the question', () => seen.includes('chatgpt: write a short thank you email'))
    await until('what it could do', () => seen.some((s) => s.startsWith('got')))
    assert.ok(seen.includes('got refused') || seen.includes('got nothing to call'), seen.join())
    const last = () => p.eval(`return window.sites.filter(a=>a[0]==='place').at(-1)?.[2]??null`)
    await until('its place', async () => (await last())?.width > 300)
    const at = await last(), box = await p.eval(`const b=document.querySelector('.ask-page .hole').getBoundingClientRect(),k=devicePixelRatio;return [b.left*k,b.top*k,b.width*k,b.height*k].map(Math.round)`)
    assert.deepEqual([at.x, at.y, at.width, at.height], box)
    // it makes room for what shellBay shows, and comes back
    await item('New session')
    await until('it to make room', async () => (await last()) === null)
    await p.key('Escape')
    await until('it again', async () => (await last()) !== null)
    await p.eval(`document.querySelectorAll('.ask-page input')[1].click()`)
    await until('the other site', () => seen.some((s) => s === 'gemini: '))
    await p.shot(path.join(shots, 'ask.png'))
    // Gemini takes no question in its address. The note that says so must not be behind the website
    await p.eval(`window.copied='';try{bay.copy=(t)=>{window.copied=t}}catch{}`)
    assert.equal(await p.eval(`bay.copy('x');return window.copied`), 'x', 'the test must not use the real clipboard')
    await item('Search')
    await until('the offer again', () => p.eval(`return /Ask Gemini/.test(document.querySelector('.search').innerText)`))
    await item('Ask Gemini')
    await until('the note in view', () => p.eval(`const t=document.querySelector('.toast'),a=window.sites.filter(a=>a[0]==='place').at(-1)?.[2];return !!t&&!!a&&(a.y+a.height)/devicePixelRatio<=t.getBoundingClientRect().top`))
    assert.equal(await p.eval(`return window.copied`), 'write a short thank you email')
    await item('Home'); await until('it to be away', async () => (await last()) === null)
    // what was still loading is let finish first
    let n = -1; await until('the loads to settle', async () => { const was = seen.length; await sleep(600); return was === seen.length && (n = was, true) })
    await item('Quick ask'); await sleep(800)
    assert.equal(seen.length, n, 'going back to it does not load it again')
    p.close()
  } finally { app.killTree(); server.close(); delete process.env.SHELLBAY_SITE; await endKeeper(home) }
})
