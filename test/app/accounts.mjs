import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const id = (n) => `0000000${n}-0000-4000-8000-000000000000`

test('a second Claude account is seen, continued in its own folder, and can be added', async () => {
  const home = newHome(), first = path.join(home, 'c'), second = path.join(home, 'c-personal'), social = path.join(home, 'social')
  for (const d of [path.join(first, 'projects', 'a'), path.join(second, 'projects', 'a'), path.join(second, 'sessions'), social]) fs.mkdirSync(d, { recursive: true })
  const chat = (dir, n, title, old) => {
    const f = path.join(dir, 'projects', 'a', `${id(n)}.jsonl`)
    fs.writeFileSync(f, [{ type: 'user', entrypoint: 'cli', cwd: social, message: { content: 'You are the poster' } }, { type: 'ai-title', aiTitle: title }].map((l) => JSON.stringify(l)).join('\n') + '\n')
    if (old) fs.utimesSync(f, 1_700_000_000, 1_700_000_000)
  }
  // older than everything that fits in the list
  chat(second, 1, 'Poster agent', true); chat(second, 2, 'Commenter agent')
  const runs = spawn('ping', ['-n', '300', '127.0.0.1'], { stdio: 'ignore' })
  fs.writeFileSync(path.join(second, 'sessions', `${runs.pid}.json`), JSON.stringify({ pid: runs.pid, sessionId: id(1), status: 'idle', entrypoint: 'cli', name: 'Poster agent', startedAt: Date.now(), updatedAt: Date.now() }))
  for (let n = 100; n < 160; n++) { const x = String(n); fs.writeFileSync(path.join(first, 'projects', 'a', `00000${x}-0000-4000-8000-000000000000.jsonl`), JSON.stringify({ type: 'user', entrypoint: 'cli', cwd: social, message: { content: `Chat ${x}` } }) + '\n') }
  for (const [dir, emailAddress] of [[first, 'me@work.example'], [second, 'long.name@some-longer-home.example']]) fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress } }))
  const stub = path.join(home, 'claude.cmd')
  fs.writeFileSync(stub, '@echo in [%CLAUDE_CONFIG_DIR%]\r\n@ping -n 60 127.0.0.1 >nul\r\n')
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: first, CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const app = await launch(home)
  try {
    const p = await app.page(), at = (q) => p.eval(`return document.querySelector(${JSON.stringify(q)})?.innerText ?? ''`), click = (q, t) => p.eval(`[...document.querySelectorAll(${JSON.stringify(q)})].find(b=>b.innerText.includes(${JSON.stringify(t)})).click()`)
    await until('it on Home', async () => /social\s*In other terminals[\s\S]*Poster agent/.test(await at('.home'))).catch(async (e) => { throw new Error(`${e.message}: ${await p.text()}`) })
    assert.match(await at('aside nav'), /Poster agent[\s\S]*Claude personal/)
    await until('it in the record', () => fs.readFileSync(path.join(home, 'outside.json'), 'utf8').includes(id(1)))
    await click('.home button', 'Move 1 chat into shellBay')
    await until('the question', async () => /Poster agent[\s\S]*Claude personal[\s\S]*Close their windows[\s\S]*Move 1/.test(await at('dialog')))
    await p.shot(path.join(shots, 'gather.png'))
    await click('dialog button', 'Cancel')
    // continued where its sign-in and chats are
    const screen = () => p.eval(`const t=window.shellbayTerminal,b=t?.buffer.active;let s='';if(b)for(let i=0;i<b.length;i++)s+=b.getLine(i).translateToString(true);return s`)
    const made = await p.eval(`return bay.ask('create',{command:${JSON.stringify(stub)},cwd:${JSON.stringify(social)},chatId:${JSON.stringify(id(2))},title:'Commenter agent'})`)
    assert.equal(made.account, 'personal')
    await p.eval(`document.querySelector('[data-session="${made.id}"]').click()`)
    await until('its folder', async () => (await screen()).replace(/\s/g, '').includes(`in[${second}]`.replace(/\s/g, '')))
    if (!(await at('.files'))) await p.eval(`document.querySelector('.show-files').click()`)
    await until('who it runs as', async () => /Claude account: long\.name@some-longer-home\.example/.test(await at('.files header')))
    assert.doesNotMatch(await at('.address'), /@/)
    assert.ok(await p.eval(`const e=document.querySelector('.files header .whole');return e.scrollWidth<=e.clientWidth`), 'the whole address shows')
    await p.shot(path.join(shots, 'account-panel.png'))
    // a new one
    assert.deepEqual(await p.eval(`return bay.addAccount('work')`), ['personal', 'work'])
    assert.ok(fs.existsSync(path.join(home, 'c-work', 'projects')))
    assert.match(await p.eval(`return bay.addAccount('../x').catch(e=>e.message)`), /small letters/)
    const fresh = await p.eval(`return bay.ask('create',{command:${JSON.stringify(stub)},cwd:${JSON.stringify(social)},account:'work'})`)
    assert.equal(fresh.account, 'work')
    await p.eval(`document.querySelector('.menu button').click()`)
    await until('the dialog', async () => /New session/.test(await at('dialog')))
    await p.eval(`[...document.querySelectorAll('dialog input[name=kind]')][0].click()`)
    await until('the choice', async () => /Claude account[\s\S]*The Claude sign-in this session uses/.test(await at('dialog')))
    await until('both', async () => /me@work\.example \(default\) long\.name@some-longer-home\.example \(personal\) work Add another account/.test(await p.eval(`return [...document.querySelectorAll('dialog option')].map(o=>o.textContent).join(' ')`)))
    await p.shot(path.join(shots, 'accounts.png'))
    // acting without asking is added to the command, and remembered
    const command = () => p.eval(`return [...document.querySelectorAll('dialog label.field')].find(l=>l.innerText.startsWith('Command')).querySelector('input').value`)
    await p.eval(`[...document.querySelectorAll('dialog label.check')].find(l=>/act without asking/.test(l.innerText)).querySelector('input').click()`)
    await until('the flag', async () => /^claude --permission-mode bypassPermissions$/.test(await command()))
    assert.equal(await p.eval(`return localStorage.getItem('yolo claude')`), '1')
    await p.eval(`[...document.querySelectorAll('dialog button')].find(b=>b.innerText==='Cancel').click()`)
    await click('.menu button', 'Home')
    await until('Home with both', async () => /Open now[\s\S]*Commenter agent/.test(await at('.home')))
    await p.shot(path.join(shots, 'home.png'))
    await click('.menu button', 'Search')
    await until('the search tab', async () => p.eval(`return !!document.querySelector('.search:not([hidden])') && document.activeElement.getAttribute('role')==='combobox' && [...document.querySelectorAll('.bar [role=tab], .bar button')].some(b=>b.innerText.includes('Search'))`))
    await p.shot(path.join(shots, 'search.png'))
    p.close()
  } finally { runs.kill(); app.killTree(); await endKeeper(home) }
})
