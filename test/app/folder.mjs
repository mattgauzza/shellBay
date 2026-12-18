import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { EXE, endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots')

test('a folder opened from Explorer shows the page of its project, or says that nothing was done in it yet', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), inside = path.join(shop, 'src'), site = path.join(home, 'site')
  for (const d of [inside, site, path.join(home, 'c'), path.join(home, 'x'), path.join(home, 'p')]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(shop, 'package.json'), JSON.stringify({ scripts: { dev: 'node -e "console.log(`ready ${6*7}`);setInterval(()=>{},1000)"' } }))
  fs.writeFileSync(path.join(shop, 'a.txt'), 'one\n')
  for (const a of [['init', '-qb', 'main'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'First version']]) execFileSync('git', ['-C', shop, ...a])
  fs.writeFileSync(path.join(shop, 'a.txt'), 'one\nnew line\n')
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const app = await launch(home)
  // what Explorer runs: a second copy, which hands the folder over and ends
  const open = (folder) => execFileSync(EXE, ['--open', folder], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_QUIET: '1', SHELLBAY_HISTORY: '0' } })
  try {
    const p = await app.page()
    await until('the window', async () => /Start a session/.test(await p.text()))
    const page = () => p.eval(`return document.querySelector('.project-page:not([hidden])')?.innerText ?? ''`), press = (q, t) => p.eval(`const b=[...document.querySelectorAll(${JSON.stringify(q)})].find(b=>b.innerText.trim().startsWith(${JSON.stringify(t)}));if(!b)throw Error('no '+${JSON.stringify(t)});b.click()`)
    open(site)
    await until('its page', async () => /^site\s[\s\S]*Start new[\s\S]*PowerShell[\s\S]*Nothing is open/.test(await page()))
    open(inside)
    await until('the project it is in', async () => /^shop\s[\s\S]*\\src[\s\S]*Branch: main/.test(await page()))
    open(shop)
    await until('its commands and commits', async () => /dev\s*Run[\s\S]*Not committed \+1[\s\S]*First version/.test(await page()))
    assert.match(await p.eval(`return document.querySelector('[role=tab][aria-selected=true]').innerText`), /shop/)
    await press('.project-page .card button', 'dev')
    await until('it to run', async () => /ready 42/.test(await p.eval(`const b=window.shellbayTerminal?.buffer.active;let s='';if(b)for(let i=0;i<b.length;i++)s+=b.getLine(i).translateToString(true)+'\\n';return s`)), 30_000)
    await p.eval(`bay.ask('create',{command:'ping -n 60 127.0.0.1',cwd:${JSON.stringify(site)}})`)
    await until('both', () => p.eval(`return document.querySelectorAll('[data-session]').length===2`))
    await press('aside .project', 'shop')
    await until('what runs in it, and not the other one', async () => { const t = await page(); return /Open now\s*[\s\S]*npm run dev[\s\S]*Running/.test(t) && !/ping/.test(t) })
    // the note is kept
    await p.eval(`const t=document.querySelector('.note-box');t.focus();document.execCommand('insertText',false,'Ask about the logo')`)
    await until('the note on disk', () => fs.existsSync(path.join(home, 'notes.json')) && fs.readFileSync(path.join(home, 'notes.json'), 'utf8').includes('Ask about the logo'))
    await sleep(300); await p.shot(path.join(shots, 'project-page.png'))
    await press('.tabs .of', 'site')
    await until('the other page', async () => /^site[\s\S]*ping -n 60/.test(await page()))
    await press('aside .project', 'shop')
    await until('the note', () => p.eval(`return document.querySelector('.note-box')?.value==='Ask about the logo'`))
    await press('.project-page button', 'Review 1')
    await until('what changed', async () => /new line[\s\S]*/.test(await p.eval(`return document.querySelector('.review')?.innerText ?? ''`)))
    // in a tab of its own
    assert.ok(await p.eval(`return [...document.querySelectorAll('.tab')].some(t=>/Changes: shop/.test(t.innerText))`), 'it has a tab')
    await press('.review button', 'Close')
    await until('the page again', async () => /^shop/.test(await page()))
    // closed, it is one of the previous ones
    await p.eval(`for(const s of document.querySelectorAll('[data-session]'))await bay.ask('close',{id:s.dataset.session})`)
    await until('it under previous', async () => /Nothing is open[\s\S]*Previous sessions[\s\S]*npm run dev/.test(await page()))

    // the sea while a program has not said anything
    const quiet = await p.eval(`return (await bay.ask('create',{command:'node -e "setTimeout(()=>console.log(String(6*7)),9000)"',cwd:${JSON.stringify(site)}})).id`)
    await p.eval(`document.querySelector('[data-session="${quiet}"]').click()`)
    await until('the sea', () => p.eval(`return !!document.querySelector('.waves')`))
    const look = () => p.eval(`return document.querySelector('.waves').toDataURL().length+document.querySelector('.waves').toDataURL().slice(-2000)`)
    await sleep(1500); const a = await look(); await p.shot(path.join(shots, 'waves-1.png'))
    await sleep(1200); assert.notEqual(await look(), a, 'it moves'); await p.shot(path.join(shots, 'waves-2.png'))
    await until('it to make room for the terminal', () => p.eval(`return !document.querySelector('.waves')`))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
