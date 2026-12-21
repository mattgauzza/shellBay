import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots')

test('what works or was last busy is on top, and a session can be told about to another agent', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), q = JSON.stringify, chats = path.join(home, 'c', 'projects', 'a')
  for (const d of [shop, chats]) fs.mkdirSync(d, { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  // an agent that works after a "w", is done after a "d", and shows what else is typed
  fs.writeFileSync(path.join(home, 'agent.mjs'), `
    import fs from 'node:fs'
    const { hooks } = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--settings') + 1], 'utf8')), chat = process.argv[process.argv.indexOf('--session-id') + 1]
    const tell = (e, m) => { const h = hooks[e][0].hooks[0]; return fetch(h.url, { method: 'POST', headers: { ...h.headers, 'content-type': 'application/json' }, body: JSON.stringify({ hook_event_name: e, session_id: chat, ...m }) }) }
    process.stdin.setRawMode?.(true); setInterval(() => {}, 1000); console.log('READY')
    process.stdin.on('data', (d) => { const t = String(d); if (t === 'w') void tell('UserPromptSubmit', { prompt: 'go on' }); else if (t === 'd') void tell('Stop', {}); else process.stdout.write('GOT ' + t) })`)
  fs.writeFileSync(path.join(home, 'claude.ps1'), `& node '${path.join(home, 'agent.mjs')}' @args\nexit $LASTEXITCODE`)
  const app = await launch(home)
  try {
    const p = await app.page(), names = () => p.eval(`return [...document.querySelectorAll('aside [data-session] b')].map(b=>b.innerText).join()`), tabs = () => p.eval(`return [...document.querySelectorAll('.tab [role=tab]')].map(b=>b.innerText.trim()).join()`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const ids = {}
    for (const n of ['One', 'Two', 'Three']) {
      ids[n] = await p.eval(`const s=await bay.ask('create',{command:${q(`& '${path.join(home, 'claude.ps1')}'`)},cwd:${q(shop)}});await bay.ask('rename',{id:s.id,title:${q(n)}});return s.id`)
      await p.eval(`document.querySelector('[data-session="${ids[n]}"]')?.click()`)
      await until(`${n} to run`, () => p.eval(`const b=window.shellbayTerminal?.buffer.active;return !!b&&document.querySelector('.tab.on')?.innerText.includes(${q(n)})&&/READY/.test([0,1,2].map(i=>b.getLine(i)?.translateToString()).join())`), 40_000)
    }
    assert.equal(await tabs(), 'One,Two,Three')
    const type = (n, t) => p.eval(`bay.write('${ids[n]}',${q(t)})`)
    await type('Two', 'w'); await until('the working one on top', async () => (await names()).startsWith('Two,'))
    await type('One', 'w'); await until('the latest of them first', async () => (await names()) === 'One,Two,Three')
    await type('One', 'd'); await until('it under the one that works', async () => (await names()) === 'Two,One,Three')
    await type('Two', 'd'); await until('both to be done', () => p.eval(`return !document.querySelector('aside .dot.working')`))
    assert.equal(await names(), 'Two,One,Three')
    await p.eval(`document.querySelector('[data-session="${ids.One}"]').click()`); await sleep(1200)
    assert.equal(await names(), 'Two,One,Three', 'looking at one does not move it')
    assert.equal(await tabs(), 'One,Two,Three', 'the tabs stay')

    const chat = await p.eval(`return (await bay.ask('rename',{id:'${ids.Three}',title:'Fix "cart" total'}),0)`).then(() => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'))).then((l) => (l.sessions ?? l).find((s) => s.id === ids.Three).chatId)
    const file = path.join(chats, `${chat}.jsonl`); fs.writeFileSync(file, '{}\n')
    await p.eval(`window.copied=[];bay.copy=(t)=>copied.push(t)`)
    const copied = () => p.eval(`return copied.at(-1)??''`), row = `document.querySelector('[data-session="${ids.Three}"]')`, right = (t) => t.includes(`called "Fix "cart" total" in ${shop}. Its session ID is ${chat} and its transcript is ${file}.`) && !t.includes('\n')
    await p.eval(`${row}.parentElement.querySelector('[aria-label^="Copy a note"]').click()`)
    await until('the note', async () => right(await copied())).catch(async (e) => { throw new Error(`${e.message}: ${await copied()}`) })
    await p.eval(`copied.length=0;const e=${row};e.focus();e.dispatchEvent(new KeyboardEvent('keydown',{key:'c',ctrlKey:true,bubbles:true,cancelable:true}))`)
    await until('the note by Ctrl+C', async () => right(await copied()))
    await p.eval(`const r=${row}.getBoundingClientRect();${row}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+60,clientY:r.top+20}))`)
    await until('the menu', async () => /Copy a note for another agent[\s\S]*Copy the session ID[\s\S]*Rename[\s\S]*Close/.test(await p.eval(`return document.querySelector('.file-menu')?.innerText??''`)))
    await p.shot(path.join(shots, 'session-menu.png'))
    await p.eval(`[...document.querySelectorAll('.file-menu button')].find(b=>b.innerText==='Rename').click()`)
    await until('its name to be typed', () => p.eval(`return document.activeElement.className==='rename'`)); await sleep(400)
    assert.equal(await p.eval(`return document.activeElement.className`), 'rename'); await p.key('Escape')
    // dropped on the agent on screen
    await p.eval(`const d=window.carried=new DataTransfer();d.setData('application/x-shellbay','${ids.Three}');document.querySelector('.work .term').dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:d}))`)
    await until('the place', async () => /Drop here to tell this agent/.test(await p.text()))
    await p.shot(path.join(shots, 'tell.png'))
    await p.eval(`document.querySelector('.work .term').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:carried}))`)
    await until('the agent to get it', () => p.eval(`const b=window.shellbayTerminal.buffer.active;let s='';for(let i=0;i<b.length;i++)s+=b.getLine(i).translateToString();return /GOT.*For background/.test(s)&&s.replace(/\\s/g,'').includes('${chat}')`))
    assert.doesNotMatch(await p.text(), /Drop here to tell/)

    // a new keeper starts every session again, which is not something happening in them: none moves up
    const moved = async () => { const l = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')); return Object.fromEntries((l.sessions ?? l).filter((s) => Object.values(ids).includes(s.id)).map((s) => [s.id, [s.movedAt, s.endedAt === null || s.endedAt === undefined]])) }
    const before = await moved(); await sleep(1200)
    await p.eval(`bay.renewKeeper()`)
    await until('the sessions running again', async () => { const now = await moved(); return Object.keys(before).every((id) => now[id]?.[1]) }, 60_000)
    await until('them settled', () => p.eval(`return !document.querySelector('aside .dot.working')`), 30_000); await sleep(3000)
    const after = await moved()
    assert.deepEqual(Object.fromEntries(Object.keys(before).map((id) => [id, after[id][0]])), Object.fromEntries(Object.keys(before).map((id) => [id, before[id][0]])), 'when each last moved stays as it was')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
