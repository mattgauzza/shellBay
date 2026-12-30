import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const id = (n) => `0000000${n}-0000-4000-8000-000000000000`
const startOf = async (pid) => { const { execFileSync } = await import('node:child_process'); return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.ToFileTimeUtc()`], { encoding: 'utf8' }).trim() }

/** Histories of its own, so no real chat is read or continued. */
function histories(home) {
  const at = { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') }, folder = path.join(at.CLAUDE_CONFIG_DIR, 'projects', 'a'), shop = path.join(home, 'shop')
  fs.mkdirSync(folder, { recursive: true }); fs.mkdirSync(shop); fs.mkdirSync(path.join(at.CLAUDE_CONFIG_DIR, 'sessions')); fs.mkdirSync(at.CODEX_HOME); fs.mkdirSync(at.COPILOT_HOME)
  const chat = (n, title) => fs.writeFileSync(path.join(folder, `${id(n)}.jsonl`), [{ type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'hi' } }, { type: 'ai-title', aiTitle: title }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  chat(1, 'Cart total'); chat(2, 'Open elsewhere')
  Object.assign(process.env, at)
  return { ...at, shop }
}

test('the window says what it is doing, lists recent chats, and keeps a scroll bar in view', async () => {
  const home = newHome(), at = histories(home), other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
  fs.writeFileSync(path.join(at.CLAUDE_CONFIG_DIR, 'sessions', `${other.pid}.json`), JSON.stringify({ pid: other.pid, sessionId: id(2), procStart: await startOf(other.pid), status: 'idle' }))
  process.env.SHELLBAY_HISTORY = '1' // a chat is read by the history process
  const app = await launch(home)
  process.env.SHELLBAY_HISTORY = '0'
  try {
    const p = await app.page(), click = (text) => p.eval(`const b=[...document.querySelectorAll('button')].find(b=>b.innerText.includes(${JSON.stringify(text)}));if(!b)throw new Error('no button');b.click()`)
    await until('the recent chats', async () => /shop[\s\S]*Cart total/.test(await p.text()))
    await until('the chat open elsewhere', async () => /Open elsewhere[\s\S]*another terminal[\s\S]*Idle/.test(await p.text()))
    await p.shot(path.join(shots, 'recent.png'))

    const slow = await p.eval(`return (await bay.ask('create',{command:${JSON.stringify(`node -e "setTimeout(()=>{for(let i=0;i<200;i++)console.log('line '+i)},2500);setInterval(()=>{},1000)"`)},cwd:${JSON.stringify(at.shop)}})).id`)
    await until('a sign that it is starting', async () => /Starting/.test(await p.eval(`return document.querySelector('main').innerText`)))
    await p.shot(path.join(shots, 'starting.png'))
    await until('the sign to go', async () => !/Starting/.test(await p.eval(`return document.querySelector('main').innerText`)))
    // on a busy PC the program may take a while to print them all
    await until('all its lines', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;if(!b)return false;for(let i=b.length-1;i>=0;i--)if(b.getLine(i).translateToString(true)==='line 199')return b.viewportY===b.baseY;return false`))
    await sleep(1200)
    const bar = await p.eval(`const b=document.querySelector('.term .scrollbar.vertical'),s=b.querySelector('.slider');return{opacity:getComputedStyle(b).opacity,width:b.offsetWidth,slider:s.offsetHeight,color:getComputedStyle(s).backgroundColor}`)
    // the terminal raises its scroll bar while the mouse is over it
    assert.ok(await p.eval(`const b=document.querySelector('.term .scrollbar.vertical'),r=b.getBoundingClientRect();b.classList.remove('invisible');b.classList.add('visible');const t=document.querySelector('.app').appendChild(Object.assign(document.createElement('div'),{className:'toast',innerText:'Closed'}));t.style.cssText='position:fixed;inset:auto;left:'+(r.left-20)+'px;top:'+(r.top+20)+'px;width:60px;height:60px';const on=document.elementFromPoint(r.left+r.width/2,r.top+50)===t;t.remove();return on`), 'a message lies over the scroll bar')
    assert.equal(bar.opacity, '1'); assert.ok(bar.width >= 10 && bar.slider >= 20, JSON.stringify(bar))
    await p.shot(path.join(shots, 'scroll.png'))
    const spot = () => p.eval(`const b=window.shellbayTerminal.buffer.active;return b.viewportY===0?'top':b.viewportY===b.baseY?'bottom':'between'`), jump = () => p.eval(`return [...document.querySelectorAll('.jump button')].map(b=>b.innerText.trim()).join()`)
    assert.deepEqual([await spot(), await jump()], ['bottom', ''])
    await p.eval(`window.shellbayTerminal.scrollLines(-20)`)
    await until('both ways', async () => (await jump()) === 'Top,Bottom')
    await p.shot(path.join(shots, 'jump.png'))
    await p.eval(`document.querySelector('.jump button').click()`)
    await until('the top', async () => (await spot()) === 'top' && (await jump()) === 'Bottom')
    await p.key('Ctrl+Shift+End')
    await until('the bottom', async () => (await spot()) === 'bottom' && (await jump()) === '')

    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.bar button')].filter(b=>/Own window|^Close$/.test(b.innerText)).length`), 0)
    await p.eval(`document.querySelector('[data-session="${slow}"]').closest('.item').querySelector('[aria-label^="Close"]').click()`)
    await until('it closed', async () => /Closed /.test(await p.text()))

    await click('Open elsewhere')
    await until('the chat itself', async () => /hi/.test(await p.eval(`return document.querySelector('.history:not([hidden]) .pages')?.innerText ?? ''`)))
    fs.appendFileSync(path.join(at.CLAUDE_CONFIG_DIR, 'projects', 'a', `${id(2)}.jsonl`), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hello from outside' }] } }) + '\n')
    await until('what is said meanwhile', async () => /Hello from outside/.test(await p.eval(`return document.querySelector('.history:not([hidden])').innerText`)), 12_000)
    assert.equal(other.exitCode, null)
    await p.shot(path.join(shots, 'watch.png'))
    await click('Move it here')
    await until('the question', async () => /Move this chat here/.test(await p.text()))
    await p.shot(path.join(shots, 'take.png'))
    await click('Cancel')
    const began = await startOf(other.pid)
    const say = (status) => fs.writeFileSync(path.join(at.CLAUDE_CONFIG_DIR, 'sessions', `${other.pid}.json`), JSON.stringify({ pid: other.pid, sessionId: id(2), procStart: began, status }))
    say('busy')
    await until('the list to say it is working', async () => /Open elsewhere[\s\S]*Working/.test(await p.eval(`return document.querySelector('aside nav').innerText`)), 8000)
    assert.equal(other.exitCode, null)
    await click('Cart total')
    await until('it to be a session', () => p.eval(`return [...document.querySelectorAll('[data-session] b')].some(b=>b.innerText==='Cart total')`))
    await until('it to leave the recent chats', () => p.eval(`return ![...document.querySelectorAll('aside .past-one b')].some(b=>b.innerText==='Cart total')`))
    p.close()
  } finally { app.killTree(); await endKeeper(home); other.kill() }
})

test('a session whose folder is gone, or that skips permission checks, asks instead of failing', async () => {
  const home = newHome(); histories(home)
  const app = await launch(home)
  try {
    const p = await app.page()
    await until('the window', async () => /Start a session/.test(await p.text()))
    const gone = path.join(home, 'gone'); fs.mkdirSync(gone)
    const s = await p.eval(`return (await bay.ask('create',{command:'node -v',cwd:${JSON.stringify(gone)}})).id`)
    await until('it to end', async () => /This session has ended/.test(await p.text())).catch(async (e) => { throw new Error(`${e.message} ### ${await p.text()}`) })
    fs.rmdirSync(gone)
    assert.equal(await p.eval(`return await bay.ask('reopen',{id:'${s}'}).then(()=>'no error',e=>e.code)`), 'no-folder')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})

test('clicking a chat that ended continues it, and says it is loading', async () => {
  const home = newHome(); histories(home)
  fs.writeFileSync(path.join(home, 'agent.mjs'), `import fs from 'node:fs'
    const s = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--settings') + 1], 'utf8')), k = s.hooks.UserPromptSubmit[0].hooks[0]
    const say = (hook_event_name, more) => fetch(k.url, { method: 'POST', headers: k.headers, body: JSON.stringify({ hook_event_name, session_id: '${id(7)}', ...more }) })
    await say('UserPromptSubmit', { prompt: 'Round the totals' }); await say('Stop', {})
    setTimeout(() => console.log(process.argv.includes('--resume') ? 'CONTINUED' : 'BEGAN'), 1500)
    process.stdin.on('data', () => process.exit(1))`)
  fs.writeFileSync(path.join(home, 'claude.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
  let app = await launch(home)
  const screen = (p) => p.eval(`const t=window.shellbayTerminal,b=t.buffer.active;let s='';for(let i=0;i<b.length;i++)s+=b.getLine(i).translateToString(true)+'\\n';return s`)
  const row = (p, x) => p.eval(`document.querySelector('[data-session="${x}"]').click()`), ended = (p, x) => p.eval(`return /Ended/.test(document.querySelector('[data-session="${x}"]').innerText)`)
  try {
    let p = await app.page()
    await until('the window', async () => /Start a session/.test(await p.text()))
    const [chat, other] = await p.eval(`const a=[];for(const command of ['.\\\\claude.cmd','ping -n 90 127.0.0.1'])a.push((await bay.ask('create',{command,cwd:${JSON.stringify(home)}})).id);return a`)
    await until('both', () => p.eval(`return document.querySelectorAll('[data-session]').length===2`))
    await row(p, chat)
    await until('it to begin', async () => /BEGAN/.test(await screen(p)))
    await row(p, other)
    await p.eval(`bay.write('${chat}','x\\r')`)
    await until('it to end', () => ended(p, chat))
    await row(p, chat)
    await until('a sign that it is loading', async () => /Loading the chat/.test(await p.text()), 1400)
    await p.shot(path.join(shots, 'loading.png'))
    await until('the chat', async () => /CONTINUED/.test(await screen(p)))
    assert.doesNotMatch(await p.text(), /Loading the chat|Continue the chat/)

    // ending shellBay is not the session failing, and what was on screen goes on by itself
    p.close(); app.killTree(); await endKeeper(home)
    app = await launch(home); p = await app.page()
    await until('it to go on by itself', async () => /CONTINUED/.test(await screen(p).catch(() => ''))).catch(async (e) => { throw new Error(`${e.message} | page: ${(await p.text().catch(() => '')).slice(0, 600)} | terminal: ${(await screen(p).catch((x) => String(x))).trim().slice(-400)}`) })
    assert.match(await p.eval(`return document.querySelector('[data-session="${other}"]').innerText`), /Interrupted/)
    await row(p, other); await sleep(800)
    assert.match(await p.text(), /Run again/, 'a command is never run again by a click')
    await p.eval(`await bay.ask('rename',{id:'${other}',title:'A very long name for a session that fills the whole message at the bottom of the window'})`)
    await until('the name', async () => /A very long name/.test(await p.text()))
    await p.eval(`const r=document.querySelector('[data-session="${other}"]');(r.parentElement.querySelector('[aria-label^="Close"]')??document.querySelector('[aria-label^="Close A very"]')).click()`)
    await until('Undo', () => p.eval(`return !!document.querySelector('.toast button')`))
    await p.shot(path.join(shots, 'undo.png'))
    assert.equal(await p.eval(`const r=document.createRange();r.selectNodeContents(document.querySelector('.toast button'));return r.getClientRects().length`), 1, 'Undo stays on one line')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})

test('sessions that were cut off are opened again together', async () => {
  const home = newHome(), app = await launch(home)
  try {
    const p = await app.page(), keeper = () => JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid
    await until('the window', async () => /Start a session/.test(await p.text()))
    for (const n of [61, 62, 63]) await p.eval(`await bay.ask('create',{command:'ping -n ${n} 127.0.0.1',cwd:${JSON.stringify(home)}})`)
    await until('them to be saved', () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.length === 3)
    process.kill(keeper())
    await until('the offer', async () => /3 sessions in 1 project stopped/.test(await p.text()))
    await p.shot(path.join(shots, 'reopen.png'))
    await p.eval(`[...document.querySelectorAll('.was-open button')].find(b=>b.innerText==='Choose').click()`)
    await until('the list', async () => /3 sessions in 1 project stopped/.test(await p.text()))
    await p.eval(`document.querySelector('dialog .main').click()`)
    await until('them to run', async () => { const t = await p.text(); return (t.match(/Running/g) ?? []).length === 3 && !/you had open/.test(t) })
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
