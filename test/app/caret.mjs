import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, engines, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC', 'base64')

test('The caret stands where the words are drawn, with tags, wrapped lines and a message taller than the box', async () => {
  const home = newHome(), { claude } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
    await until('the box', () => p.eval(`return !!document.querySelector('.composer textarea:not(:disabled)')`))
    // the words lie twice: in the text box, which has the caret, and in the layer under it, which is seen. Each character's place in both
    const gap = async (ms = 150) => {
      await sleep(ms)
      const { root } = await p.send('DOM.getDocument', { depth: -1, pierce: true })
      const find = (n, ok) => { if (ok(n)) return n; for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) { const f = find(c, ok); if (f) return f } }
      const has = (n, k, v) => { const a = n.attributes ?? [], i = a.indexOf(k); return i >= 0 && a[i + 1].split(' ').includes(v) }
      const box = find(find(root, (n) => has(n, 'class', 'composer')), (n) => n.nodeName === 'TEXTAREA')
      const inner = find(box, (n) => n !== box && n.nodeName === 'DIV' && !has(n, 'id', 'placeholder'))
      const { object } = await p.send('DOM.resolveNode', { backendNodeId: inner.backendNodeId })
      const r = await p.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: `function(){
        const places=(el)=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),out=[];while(w.nextNode()){const t=w.currentNode;for(let i=0;i<t.data.length;i++){if(/[\\s\\u200b]/.test(t.data[i]))continue;const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+1);const b=r.getBoundingClientRect();out.push([t.data[i],b.left,b.top])}}return out}
        const m=document.querySelector('.composer .marks'),t=document.querySelector('.composer textarea'),a=places(this),b=places(m);let worst=[0,'',0,0];
        a.forEach((x,i)=>{const y=b[i]??['?',0,0],d=Math.max(Math.abs(x[1]-y[1]),Math.abs(x[2]-y[2]));if(d>worst[0])worst=[d,x[0]+i,x[1]-y[1],x[2]-y[2]]});
        return {n:[a.length,b.length],worst,width:t.clientWidth,mwidth:m.clientWidth,scroll:[t.scrollTop,m.scrollTop],tall:[t.scrollHeight,m.scrollHeight]}}` })
      return r.result.value
    }
    const wrong = [], check = async (what, ms) => { const g = await gap(ms); if (process.env.SAY) console.log(what, JSON.stringify(g)); if (g.n[0] !== g.n[1] || g.worst[0] > 0.5) wrong.push(`${what}: ${JSON.stringify(g)}`) }
    const give = (n) => p.eval(`const t=document.querySelector('.composer textarea');t.focus();const d=new DataTransfer();d.items.add(new File([Uint8Array.from(atob(${q(PNG.toString('base64'))}),c=>c.charCodeAt(0))],'image.png',{type:'image/png'}));t.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))`).then(() => until(`tag ${n}`, () => p.eval(`return document.querySelector('.composer textarea').value.includes('[image ${n}]')`)))
    const write = (t) => p.send('Input.insertText', { text: t })
    await p.eval(`document.querySelector('.composer textarea').focus()`)
    await write('looks good\ni like file:///M:/Projects/GauzzaLLC/apps/artifacts/usage-c-pictures-first.html\nwill this be a % though if theres like 1000 messages? '); await give(1)
    await write('\n\n'); await give(2); await write(' this looks like it too more up not showing me savings\n\n'); await give(3)
    await write(' pause eveyrthign hsould be on top\n\ncan we make an agents context like this '); await give(4)
    await write(' and in right bar global per agent and when 1 agent')
    await check('as it was written')
    await p.shot(path.join(shots, 'caret.png'))
    // at every width the box can have, both wrap at the same words
    for (let w = 420; w <= 690; w++) { await p.eval(`document.querySelector('.composer').style.maxWidth='${w}px'`); await check(`${w} wide`, 30) }
    await p.eval(`document.querySelector('.composer').style.maxWidth=''`)
    // taller than the box: typed at its end, and lines added
    for (let i = 0; i < 6; i++) { await write(`\nline ${i} and some more words to fill it`); await check(`line ${i}`) }
    for (const c of ' typed on') await p.key(c)
    await check('typed on')
    for (let i = 0; i < 4; i++) { await p.key('Shift+Enter'); await check(`new line ${i}`) }
    await write('x'); await check('after new lines')
    for (let i = 0; i < 6; i++) await p.key('Backspace')
    await check('after Backspace')
    assert.deepEqual(wrong, [], 'each character is under the caret that types it')
    p.close()
  } finally { await endKeeper(home); app.killTree() }
})
