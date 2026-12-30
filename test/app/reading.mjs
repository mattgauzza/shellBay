import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const ID = '00000001-0000-4000-8000-000000000000'

test('A chat can be read as a page, with what it used, and a command keeps what it printed', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a')
  fs.mkdirSync(shop); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(shop, 'cart.ts'), 'x')
  // a stand-in for Claude, so nothing here talks to the real one
  const bin = path.join(home, 'bin'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'claude.cmd'), '@echo off\r\necho pretend claude\r\nping -n 120 127.0.0.1 >nul\r\n')
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  const at = new Date(Date.now() - 3_600_000).toISOString(), use = (n) => ({ id: `m${n}`, model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_creation_input_tokens: 990, cache_read_input_tokens: 41_000, output_tokens: 250 } })
  const lines = [
    { type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'Why is the total <b>off</b>?' } },
    { type: 'assistant', message: { ...use(1), content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }, { type: 'tool_use', name: 'Read', input: { file_path: path.join(shop, 'cart.ts') } }] } },
    { type: 'assistant', message: { ...use(2), content: [{ type: 'text', text: '## Rounding\n\nEach line was **rounded** first. See [cart.ts](cart.ts) and [the docs](https://example.com/a). Enter `32A8-2387`.\n\n![pixel](https://example.com/pixel.png)\n\n<img src="https://example.com/x.png" onerror="window.bad=1"><script>window.bad=1</script>\n\n| a | b |\n|---|---|\n| 1 | 2 |' }] } },
    { type: 'ai-title', aiTitle: 'Cart total' }
  ]
  fs.writeFileSync(path.join(folder, `${ID}.jsonl`), lines.map((l) => JSON.stringify({ timestamp: at, ...l })).join('\n') + '\n')
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const click = (text, within = 'body') => p.eval(`const b=[...document.querySelectorAll(${q(within + ' button')})].find(b=>b.innerText.trim()===${q(text)});if(!b)throw new Error('no button '+${q(text)});b.click()`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const id = await p.eval(`const s=await bay.ask('create',{command:${q(`& '${path.join(bin, 'claude.cmd')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Cart total'});return s.id`)
    await p.eval(`document.querySelector('[data-session]').click()`)
    await until('how much it uses', async () => /% CPU, \d+ MB/.test(await p.eval(`return document.querySelector('.address').innerText`)), 30_000)
    await click('Usage', '.files')
    await until('its numbers', async () => /claude-opus-5-5[\s\S]*In its context\s*42K tokens[\s\S]*2K\s*sent new[\s\S]*82K\s*from cache[\s\S]*500\s*written[\s\S]*\d+ MB\s*memory/.test(await p.eval(`return document.querySelector('.files').innerText`)))
    await p.shot(path.join(shots, 'usage.png'))
    await click('Chat', '.address')
    await until('the page', async () => /Why is the total <b>off<\/b>\?[\s\S]*Ran 1 command, used 1 file[\s\S]*Rounding/.test(await p.eval(`return document.querySelector('.reading-view')?.innerText??''`)))
    assert.deepEqual(await p.eval(`const r=document.querySelector('.reading-view');return [r.querySelectorAll('img,script').length,!!window.bad,r.querySelectorAll('td').length,[...r.querySelectorAll('article button.link')].map(b=>b.innerText)]`), [0, false, 2, ['cart.ts']], 'nothing is loaded and nothing runs')
    assert.ok(await p.eval(`const a=document.querySelector('.reading-view article.agent'),w=a.clientWidth;return [...a.children].every((c,i,l)=>c.offsetWidth>w*.9&&(!i||c.offsetTop>=l[i-1].offsetTop+l[i-1].offsetHeight))`), 'one thing under the other, over the whole width')
    // a web link has a copy button, so its address is copied without selecting it
    await p.eval(`window.copied=[];bay.copy=(t)=>copied.push(t)`)
    assert.equal(await p.eval(`const b=[...document.querySelectorAll('.reading-view .weblink')].find((w)=>w.querySelector('a')?.textContent==='the docs')?.querySelector('button.copy-link');if(!b)return 'none';b.click();await new Promise((r)=>setTimeout(r,50));return b.getAttribute('aria-label')+' | '+copied.at(-1)`), 'Copied | https://example.com/a')
    // its icon is drawn as lines in the text color, like the other icons, not filled black
    assert.deepEqual(await p.eval(`const s=getComputedStyle(document.querySelector('.reading-view .weblink .copy-link svg'));return [s.fill,s.stroke==='none']`), ['none', false])
    // its icon sits in the middle of the link's line, not below it
    assert.equal(await p.eval(`const w=[...document.querySelectorAll('.reading-view .weblink')].find((w)=>w.querySelector('a')?.textContent==='the docs'),a=w.querySelector('a').getBoundingClientRect(),b=w.querySelector('.copy-link').getBoundingClientRect();const off=(b.top+b.bottom)/2-(a.top+a.bottom)/2;return Math.abs(off)<=1.5||'off by '+off+' '+JSON.stringify([a.top,a.bottom,b.top,b.bottom,w.getBoundingClientRect().top,w.getBoundingClientRect().bottom])`), true, 'the copy icon lines up with the link')
    // until you point at the link it is not seen, and it never pushes the words after the link away
    assert.deepEqual(await p.eval(`const c=document.querySelector('.reading-view .copyable'),b=c.querySelector('.copy-link'),s=getComputedStyle(b);return [s.opacity,s.position,Math.round(c.getBoundingClientRect().width)===Math.round(c.querySelector('code').getBoundingClientRect().width)]`), ['0', 'absolute', true])
    await p.eval(`for(const b of document.querySelectorAll('.reading-view .copy-link'))b.style.opacity=1`)
    await p.shot(path.join(shots, 'copy-buttons.png'))
    await p.eval(`for(const b of document.querySelectorAll('.reading-view .copy-link'))b.style.opacity=''`)
    // a code in the answer has a copy button too
    assert.equal(await p.eval(`const b=[...document.querySelectorAll('.reading-view .copyable')].find((w)=>w.querySelector('code')?.textContent==='32A8-2387')?.querySelector('button.copy-link');if(!b)return 'none';b.click();await new Promise((r)=>setTimeout(r,50));return b.getAttribute('aria-label')+' | '+copied.at(-1)`), 'Copied | 32A8-2387')
    // picked words can be copied or quoted from two buttons right after where the picking ended, over what follows
    await p.eval(`const a=document.querySelector('.reading-view article.agent p');const r=document.createRange();r.setStart(a.firstChild,0);r.setEnd(a.firstChild,Math.min(18,a.firstChild.length));getSelection().removeAllRanges();getSelection().addRange(r);await new Promise((r)=>setTimeout(r,200))`)
    await p.shot(path.join(shots, 'quote-bar.png'))
    assert.deepEqual(await p.eval(`const h=[...document.querySelectorAll('.reading-view h2')].find((h)=>h.textContent==='Rounding');const r=document.createRange();r.selectNodeContents(h);getSelection().removeAllRanges();getSelection().addRange(r);await new Promise((r)=>setTimeout(r,80));const bar=document.querySelector('.quote-it');if(!bar)return 'none';const names=[...bar.querySelectorAll('button')].map((b)=>b.innerText.trim()),end=[...r.getClientRects()].at(-1),at=bar.getBoundingClientRect(),near=at.left>=end.right&&at.left-end.right<16&&at.top<end.bottom&&at.bottom>end.top;bar.querySelector('button').click();await new Promise((r)=>setTimeout(r,50));return [names,near,copied.at(-1),!!document.querySelector('.quote-it'),getSelection().toString()]`), [['Copy', 'Quote'], true, 'Rounding', false, ''])
    // while the mouse is still held to pick words, the Quote button waits, so it is not in the way
    assert.deepEqual(await p.eval(`const h=[...document.querySelectorAll('.reading-view h2')].find((h)=>h.textContent==='Rounding');h.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));const r=document.createRange();r.selectNodeContents(h);getSelection().removeAllRanges();getSelection().addRange(r);await new Promise((r)=>setTimeout(r,80));const held=!!document.querySelector('.quote-it');h.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0}));await new Promise((r)=>setTimeout(r,80));const after=!!document.querySelector('.quote-it');getSelection().removeAllRanges();return [held,after]`), [false, true])
    // the Quote button never sits on the words it quotes, even on the top line
    assert.equal(await p.eval(`const h=[...document.querySelectorAll('.reading-view h2')].find((h)=>h.textContent==='Rounding');let sc=h.parentElement;while(sc&&!/auto|scroll/.test(getComputedStyle(sc).overflowY))sc=sc.parentElement;const pad=document.createElement('div');pad.style.height='3000px';h.closest('article').after(pad);sc.scrollTop+=h.getBoundingClientRect().top-sc.getBoundingClientRect().top-4;await new Promise((r)=>setTimeout(r,50));await new Promise((r)=>setTimeout(r,50));const r=document.createRange();r.selectNodeContents(h);getSelection().removeAllRanges();getSelection().addRange(r);await new Promise((r)=>setTimeout(r,80));const q=document.querySelector('.quote-it');if(!q)return 'no quote';const a=q.getBoundingClientRect(),w=r.getBoundingClientRect();getSelection().removeAllRanges();pad.remove();return [...r.getClientRects()].every((x)=>a.right<=x.left||a.left>=x.right||a.bottom<=x.top||a.top>=x.bottom)?'clear':'covers '+JSON.stringify([a.top,a.bottom,w.top,w.bottom])`), 'clear')
    // right-clicking the chat gives a menu: on a link, its address; on chosen words, those words
    const menu = (sel) => p.eval(`const el=${sel},r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+2,clientY:r.top+2}));await new Promise((r)=>setTimeout(r,50));return [...document.querySelectorAll('.file-menu button')].map((b)=>b.textContent)`)
    const pick = (name) => p.eval(`[...document.querySelectorAll('.file-menu button')].find((b)=>b.textContent===${JSON.stringify(name)}).click();await new Promise((r)=>setTimeout(r,50))`)
    assert.deepEqual(await menu(`[...document.querySelectorAll('.reading-view a')].find((a)=>a.textContent==='the docs')`), ['Copy link', 'Open link', 'Copy message'])
    await pick('Copy link')
    assert.equal(await p.eval(`return copied.at(-1)`), 'https://example.com/a')
    await p.eval(`const h=[...document.querySelectorAll('.reading-view h2')].find((h)=>h.textContent==='Rounding'),r=document.createRange();r.selectNodeContents(h);getSelection().removeAllRanges();getSelection().addRange(r)`)
    assert.deepEqual(await menu(`[...document.querySelectorAll('.reading-view h2')].find((h)=>h.textContent==='Rounding')`), ['Copy', 'Copy message'])
    await pick('Copy')
    assert.equal(await p.eval(`return copied.at(-1)`), 'Rounding')
    assert.equal(await p.eval(`return document.querySelectorAll('.file-menu').length`), 0, 'it closes once used')
    await p.shot(path.join(shots, 'reading.png'))
    await click('Terminal', '.address')
    await until('the terminal again', () => p.eval(`return !!document.querySelector('.term')&&!document.querySelector('.reading-view')`))

    const cmd = await p.eval(`return (await bay.ask('create',{command:'1..300 | % { "line $_" }',cwd:${q(shop)}})).id`)
    await until('it to end and be kept', () => p.eval(`return /line 1\\n[\\s\\S]*line 300$/.test(await bay.output(${q(cmd)})??'')`), 40_000)
    assert.ok(fs.existsSync(path.join(home, 'screens', `${cmd}.zst`)))
    assert.equal(await p.eval(`return await bay.output(${q(id)})`), null, 'what is running is not kept yet')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
