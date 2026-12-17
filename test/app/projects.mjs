import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots'), id = (n) => `000000${String(n).padStart(2, '0')}-0000-4000-8000-000000000000`

/** Agents' folders with chats in three projects. The chat ages are in minutes. */
function made(home) {
  const at = (n) => path.join(home, 'work', n), claude = path.join(home, 'c')
  for (const d of ['shop', 'site', 'social']) fs.mkdirSync(at(d), { recursive: true })
  for (const d of ['x', 'p', 'c/projects/a', 'c/sessions']) fs.mkdirSync(path.join(home, d), { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const chat = (n, project, title, age) => {
    const when = new Date(Date.now() - age * 60_000), file = path.join(claude, 'projects/a', `${id(n)}.jsonl`)
    fs.writeFileSync(file, [{ type: 'user', entrypoint: 'cli', cwd: at(project), timestamp: when.toISOString(), message: { content: `Please do: ${title}` } }, { type: 'ai-title', aiTitle: title }].map((l) => JSON.stringify(l)).join('\n') + '\n')
    fs.utimesSync(file, when, when)
  }
  for (const [n, title] of ['Cart total', 'Slow checkout', 'Gift cards', 'Tax by state', 'Old coupon bug'].entries()) chat(n + 1, 'shop', title, 10 + n)
  chat(11, 'site', 'New footer', 100); chat(12, 'site', 'Contact form', 120)
  chat(21, 'social', 'Write the posts', 300); chat(22, 'social', 'Pick pictures', 400)
  return { at, open: (n, pid, status) => fs.writeFileSync(path.join(claude, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: id(n), status, entrypoint: 'cli', startedAt: Date.now(), updatedAt: Date.now() })) }
}

test('the list is by project, the latest first, with what is open, what is open elsewhere and what was before', async () => {
  const home = newHome(), { at, open } = made(home)
  process.env.SHELLBAY_HISTORY = '1'
  const other = spawn('ping', ['-n', '300', '127.0.0.1'], { stdio: 'ignore' }), app = await launch(home)
  process.env.SHELLBAY_HISTORY = '0'
  try {
    const p = await app.page(), names = () => p.eval(`return [...document.querySelectorAll('aside .place')].map(s=>s.dataset.project).join()`)
    const rows = (name) => p.eval(`return [...document.querySelectorAll('aside [data-project="${name}"] .session b')].map(b=>b.innerText).join()`)
    const click = (what) => p.eval(`const b=document.querySelector(${JSON.stringify(what)});if(!b)throw new Error('not there: '+${JSON.stringify(what)});b.click()`)
    await until('the projects', async () => await names() === 'shop,site,social')
    assert.equal(await rows('shop'), 'Cart total,Slow checkout,Gift cards')
    // one that is open in another terminal is in its project
    open(21, other.pid, 'busy')
    await until('it under social', async () => /Write the posts\s*Claude, another terminal\s*Working/.test(await p.eval(`return document.querySelector('[data-project=social]').innerText`)), 20_000)
    assert.equal(await rows('social'), 'Write the posts,Pick pictures')
    await until('Home to have it in its project', async () => /social\s*In other terminals\s*Write the posts/.test(await p.eval(`return document.querySelector('.home').innerText`)))
    assert.match(await p.eval(`return document.querySelector('.home').innerText`), /Recent projects[\s\S]*shop[\s\S]*Cart total/)
    // something new in a project brings it to the top
    await p.eval(`await bay.ask('create',{command:'ping -n 200 127.0.0.1',cwd:${JSON.stringify(at('site'))}})`)
    await until('site on top', async () => (await names()).startsWith('site,'))
    assert.equal(await rows('site'), 'ping -n 200 127.0.0.1,New footer,Contact form')
    await sleep(400); await p.shot(path.join(shots, 'projects.png'))
    await click('[aria-label="Home"], .menu button:nth-child(2)'); await sleep(400); await p.shot(path.join(shots, 'home-projects.png'))
    // more of one project is in the history, with the project chosen
    await click('[aria-label="More from shop"]')
    await until('the history of shop', async () => p.eval(`const h=document.querySelector('.history:not([hidden])');return h?.querySelector('select')?.value.endsWith('shop')&&/Old coupon bug/.test(h.innerText)&&!/New footer/.test(h.innerText)`))
    await sleep(300); await p.shot(path.join(shots, 'history-project.png'))
    await p.eval(`const s=document.querySelector('.history select');s.value='';s.dispatchEvent(new Event('change',{bubbles:true}))`)
    await until('all of it', async () => /New footer/.test(await p.eval(`return document.querySelector('.history').innerText`)))
    // and all projects are in the search, in the same way
    await click('aside .all')
    const found = () => p.eval(`return [...document.querySelectorAll('.part')].map(s=>s.getAttribute('aria-label')).join()`)
    await until('every project', async () => await found() === 'site,social,shop')
    await sleep(300); await p.shot(path.join(shots, 'search-projects.png'))
    await p.type('coupon')
    await until('only where it is', async () => await found() === 'shop')
    await p.eval(`document.querySelector('.search input').select()`); await p.type('settings')
    await until('things to do', async () => /Actions\s*Settings/.test(await p.eval(`return document.querySelector('#found').innerText`)))
    await p.key('Enter')
    await until('the settings', async () => /Bring back what was open[\s\S]*Explorer[\s\S]*Version \d/.test(await p.eval(`return document.querySelector('.settings:not([hidden])')?.innerText ?? ''`)))
    await sleep(300); await p.shot(path.join(shots, 'settings.png'))
    assert.ok(await p.eval(`return [...document.querySelectorAll('.option')].every(o=>o.scrollWidth<=o.clientWidth)`), 'the words stay in their box')
    // a folded project stays folded
    await click('[data-project=shop] .fold')
    await until('it to fold', async () => await rows('shop') === '')
    // with nothing open here, Home offers what was open last
    await p.eval(`for(const s of document.querySelectorAll('[data-session]'))await bay.ask('close',{id:s.dataset.session})`)
    await click('.menu button:nth-child(2)')
    await until('the last session', async () => /Load your last session\?\s*ping -n 200 127\.0\.0\.1\s*Load it/.test(await p.eval(`return document.querySelector('.home').innerText`)), 15_000)
    await p.eval(`[...document.querySelectorAll('.was-open button')].find(b=>b.innerText==='Load it').click()`)
    await until('it to run again', async () => /ping -n 200 127\.0\.0\.1\s*Command\s*Running/.test(await p.eval(`return document.querySelector('aside nav').innerText`)))
    p.close()
  } finally { other.kill(); app.killTree(); await endKeeper(home) }
})

test('what was open comes back by itself, and a command waits', async () => {
  const home = newHome(), { at } = made(home)
  let app = await launch(home)
  const states = (p) => p.eval(`return [...document.querySelectorAll('aside [data-session]')].map(s=>s.innerText.includes('Interrupted')?'stopped':'on').sort().join()`)
  const stop = async () => { const keeper = JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid; app.killTree(); try { process.kill(keeper) } catch {} await sleep(800) }
  try {
    let p = await app.page()
    await until('the window', async () => /Start a session|Open now/.test(await p.text()))
    for (const [command, d] of [['', 'shop'], ['', 'site'], ['ping -n 200 127.0.0.1', 'social']]) await p.eval(`await bay.ask('create',{command:'${command}',cwd:${JSON.stringify(at(d))}})`)
    await until('them', async () => await states(p) === 'on,on,on')
    await stop()
    app = await launch(home); p = await app.page()
    await until('the shells to be back', async () => await states(p) === 'on,on,stopped', 20_000)
    await until('word of it', async () => /Brought back 2 sessions from last time/.test(await p.text()))
    // turned off, nothing starts
    await p.eval(`localStorage.setItem('restore','0')`)
    // it is written to disk later, and much later on a busy computer
    const onDisk = () => fs.readdirSync(home, { recursive: true }).filter((f) => /Local Storage[\\/]leveldb[\\/].+\.(log|ldb)$/.test(f)).some((f) => { try { return fs.readFileSync(path.join(home, f), 'latin1').includes('\x01restore\x02\x010') } catch { return false } })
    await until('the setting on disk', async () => onDisk(), 60_000)
    await stop()
    app = await launch(home); p = await app.page()
    await until('the offer', async () => /Reopen the 3 sessions you had open/.test(await p.text())).catch(async (e) => { throw new Error(`${e.message}: ${await p.text()}`) })
    await sleep(1500)
    assert.equal(await states(p), 'stopped,stopped,stopped')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
