import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const ID = '00000003-0000-4000-8000-000000000000'

test('Pictures and files that are pasted or dropped stand as tags, and go to the agent in their place', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a'), log = path.join(folder, `${ID}.jsonl`), told = path.join(home, 'told.txt'), bin = path.join(home, 'bin')
  for (const d of [shop, folder, bin]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(told, ''); fs.writeFileSync(log, JSON.stringify({ timestamp: new Date().toISOString(), type: 'user', sessionId: ID, entrypoint: 'cli', cwd: shop, message: { content: 'Hello' } }) + '\n')
  fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${path.join(import.meta.dirname, 'pretend.mjs')}" "${log}" "${told}" %*\r\n`)
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1', SHELLBAY_SHELLS: '0' })
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify, field = () => p.eval(`return document.querySelector('.composer textarea').value`)
    // a picture from the screen has no file, and two pictures and a table can be dropped at once
    const give = (how, files) => p.eval(`const t=document.querySelector('.composer textarea');t.focus();t.setSelectionRange(t.value.length,t.value.length);const d=new DataTransfer();for(const [n,ty,x] of ${q(files)})d.items.add(new File([x],n,{type:ty}));${how === 'paste' ? `t.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))` : `window.dispatchEvent(new DragEvent('dragover',{dataTransfer:d,cancelable:true}));t.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}))`}`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:${q(`& '${path.join(bin, 'claude.cmd')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Pictures'})`)
    await p.eval(`document.querySelector('[data-session]').click()`)
    await until('its box', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;return !!b&&/fix the tests/.test(b.getLine(b.baseY+3)?.translateToString()??'')`))
    await p.eval(`[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Chat').click()`)
    await until('the box here', () => p.eval(`return !!document.querySelector('.composer textarea:not(:disabled)')`))
    // while a file is held over the window, the message box says where it goes
    await p.eval(`const d=new DataTransfer();d.items.add(new File(['x'],'a.png',{type:'image/png'}));window.dispatchEvent(new DragEvent('dragover',{dataTransfer:d,cancelable:true}))`)
    await until('the drop hint', () => p.eval(`return document.querySelector('.composer textarea').placeholder==='Drop to add it to your message' && getComputedStyle(document.querySelector('.composer > div')).borderTopStyle==='dashed'`))
    await p.shot(path.join(shots, 'attach-drop.png'))
    await p.eval(`window.dispatchEvent(new DragEvent('dragleave',{}))`)
    await give('paste', [['image.png', 'image/png', 'first picture']])
    await until('its tag', async () => (await field()) === '[image 1] ')
    await p.type('this one')
    await give('paste', [['image.png', 'image/png', 'second picture']])
    await give('drop', [['sales.csv', 'text/csv', 'a,b'], ['shot.jpg', 'image/jpeg', 'third']])
    await until('every tag', async () => (await field()) === '[image 1] this one [image 2] [csv 1] [image 3] ', 9000).catch(async (e) => { throw new Error(e.message + ': ' + q(await field()) + ' ' + await p.eval(`return document.querySelector('.composer')?.innerText`)) })
    await p.type('compare them')
    // tags show as blocks, lined up with the words
    const marks = await p.eval(`const t=document.querySelector('.composer textarea'),m=document.querySelectorAll('.composer .marks mark');return [m.length, m[0].getBoundingClientRect().top - t.getBoundingClientRect().top]`)
    assert.equal(marks[0], 4); assert.ok(marks[1] >= 0 && marks[1] < 12, `the first block sits on the first line: ${marks[1]}`)
    // Backspace right after a tag takes all of it, and its file
    await p.eval(`const t=document.querySelector('.composer textarea');const i=t.value.indexOf('[csv 1]')+7;t.focus();t.setSelectionRange(i,i)`)
    await p.key('Backspace')
    await until('the tag gone', async () => (await field()) === '[image 1] this one [image 2]  [image 3] compare them')
    await p.eval(`const t=document.querySelector('.composer textarea');t.setSelectionRange(t.value.length,t.value.length)`)
    await p.shot(path.join(shots, 'attach.png'))
    await p.eval(`window.sawWait=false;new MutationObserver(()=>{if(document.querySelector('article.you footer.held'))window.sawWait=true}).observe(document.body,{subtree:true,childList:true})`)
    await p.key('Enter')
    await until('it to go', () => /compare them/.test(fs.readFileSync(told, 'utf8')), 15000)
    const said = fs.readFileSync(told, 'utf8').trim().split('\n'), kept = path.join(home, 'attached')
    const pictures = said.filter((l) => l.startsWith('[picture ')).map((l) => fs.readFileSync(l.slice(9, -1), 'utf8'))
    assert.deepEqual(pictures, ['first picture', 'second picture', 'third'])
    const text = JSON.parse(said.at(-1)), csv = /(\S+sales\.csv)/.exec(text)?.[1]
    assert.match(text, /^\[Image #1\] this one \[Image #2\]\s*\[Image #3\] compare them$/)
    assert.equal(csv, undefined, 'the file whose tag was taken out is not sent')
    assert.equal(await field(), '')
    // the message keeps each picture's tag where it was put, and shows the pictures together at its top, each once, while it is sent and once it is saved
    const order = () => p.eval(`const a=[...document.querySelectorAll('article.you')].at(-1);const g=a.querySelector('.sent-pictures');return [g?g.querySelectorAll('.picture').length:0,!!g&&!!(g.compareDocumentPosition(a.querySelector('.asis'))&Node.DOCUMENT_POSITION_FOLLOWING),a.querySelectorAll('.asis .picture').length,[...a.querySelector('.asis').childNodes].map((n)=>n.nodeType===3?n.textContent.trim():n.classList?.contains('tag')?n.textContent.trim():'?').filter(Boolean).join(' | ')]`)
    const want = [3, true, 0, 'Image 1 | this one | Image 2 | Image 3 | compare them']
    await until('its pictures at the top', async () => JSON.stringify(await order()) === JSON.stringify(want), 15000).catch(async (e) => { throw new Error(e.message + ' ' + JSON.stringify(await order())) })
    await until('the saved message', () => p.eval(`return !document.querySelector('article.you footer.held')`), 15000)
    assert.deepEqual(await order(), want)
    await p.shot(path.join(shots, 'attach-sent.png'))
    // while it is typed into the agent it says so, not that it waits
    await until('only the saved message', () => p.eval(`return [...document.querySelectorAll('article.you')].filter((a)=>/compare them/.test(a.innerText)).length===1`), 15000)
    assert.equal(await p.eval(`return window.sawWait`), false, 'it never said it waits while it was being sent')
    // a message that is only a picture shows once, not once while sent and again once saved
    // once it is answered, the saved message has taken the place of the one that was sent
    await until('its answer', () => p.eval(`return /Done with/.test(document.querySelector('.reading-view').innerText)&&document.querySelectorAll('article.you').length===2`), 15000)
    const before = await p.eval(`return document.querySelectorAll('article.you').length`)
    await give('paste', [['only.png', 'image/png', 'only picture']])
    await until('its tag', async () => /\[image 1\]/.test(await field()), 9000)
    // Enter sends once the message before it is through, as the Send button shows
    await until('the send button', () => p.eval(`return !!document.querySelector('.composer [aria-label=Send]:enabled')`))
    await p.key('Enter')
    await until('it to go', () => /only picture|\[picture /.test(fs.readFileSync(told, 'utf8').split('compare them').at(-1)), 15000).catch(async (e) => { throw new Error(`${e.message} | box: ${await field()} | page: ${(await p.eval(`return document.querySelector('.reading-view')?.innerText??''`)).slice(-500)} | sessions: ${await p.eval(`return JSON.stringify((await bay.ask('list')).map?.((s)=>[s.status,s.endedAt])??null).slice(0,300)`).catch((x) => x.message)}`) })
    await until('one message with the picture', () => p.eval(`return document.querySelectorAll('article.you').length===${before}+1&&!document.querySelector('article.you footer')?.classList.contains('stays')`), 15000).catch(async (e) => { throw new Error(e.message + ' ' + await p.eval(`return document.querySelectorAll('article.you').length+' was '+${before}`)) })
    await sleep(1500)
    assert.equal(await p.eval(`return document.querySelectorAll('article.you').length`), before + 1, 'still once: ' + await p.eval(`return JSON.stringify([...document.querySelectorAll('article.you')].slice(-3).map((a)=>[a.innerText.slice(0,80),a.querySelector('footer')?.className??'',a.querySelectorAll('.picture').length]))`) + ' told: ' + fs.readFileSync(told, 'utf8').split('compare them').at(-1))
    p.close()
  } catch (e) { e.message += '\n' + fs.readFileSync(told, 'utf8'); throw e } finally { app.killTree(); await endKeeper(home) }
})
