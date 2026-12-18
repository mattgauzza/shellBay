import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })

test('Servers have sessions and port forwards, and Live terminals lists what runs', async () => {
  const home = newHome(), config = path.join(home, 'ssh_config')
  fs.writeFileSync(config, 'Host box\nHost locked\nHost *\n  User me\n')
  for (const d of ['c', 'x', 'p']) fs.mkdirSync(path.join(home, d))
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_SSH_CONFIG: config, SHELLBAY_SSH: path.join(import.meta.dirname, '../../app/target/debug/examples/pretend_ssh.exe') })
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const click = (text, within = 'body') => p.eval(`const b=[...document.querySelectorAll(${q(within)})].flatMap(e=>[...e.querySelectorAll('button')]).find(b=>b.offsetParent&&b.innerText.trim()===${q(text)});if(!b)throw new Error('no button '+${q(text)});b.click()`)
    const fill = (label, text) => p.eval(`const i=[...document.querySelectorAll('dialog label')].find(l=>l.innerText.trim().startsWith(${q(label)})).querySelector('input,select');const P=i.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;Object.getOwnPropertyDescriptor(P.prototype,'value').set.call(i,${q(text)});i.dispatchEvent(new Event(i.tagName==='SELECT'?'change':'input',{bubbles:true}))`)
    const page = () => p.eval(`return document.querySelector('.page:not([hidden])')?.innerText??''`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await click('Servers', '.menu')
    await until('the servers', async () => /box[\s\S]*locked/.test(await page()))
    await until('how they are', async () => /box\s+Online, Ubuntu 24\.04\.3 LTS[\s\S]*Processor\s+7%\s+Memory\s+41%\s+6\.4 GB of 16 GB[\s\S]*12 days[\s\S]*locked\s+Online, needs a password/.test(await page()))
    await p.shot(path.join(shots, 'servers-look.png'))
    for (const host of ['box', 'locked']) {
      await p.eval(`[...document.querySelectorAll('.servers section')].find(s=>s.querySelector('h2')?.innerText===${q(host)}).querySelector('header button:not(.icon)').click()`)
      await until('the form', () => p.eval(`return !!document.querySelector('dialog form')`))
      await fill('Port on the server', '5432'); await fill('Port on this PC', String(await freePort()))
      if (host === 'box') await p.shot(path.join(shots, 'forward.png'))
      await click('Add', 'dialog')
      await until('it to be saved', () => p.eval(`return !document.querySelector('dialog form')`))
    }
    await until('both states', async () => /localhost:\d+\s+to localhost:5432, connects at the start\s+On\s+Disconnect[\s\S]*The server wants a password[\s\S]*Needs sign-in/.test(await page()))
    await p.shot(path.join(shots, 'servers.png'))
    await click('Sign in')
    await until('the terminal', () => p.eval(`return document.querySelector('.address')?.innerText.startsWith('~')&&!!document.querySelector('.term')`))
    assert.equal(await p.eval(`return !!document.querySelector('.show-files,.files')`), false, 'files on a server are not here')

    await p.key('Ctrl+Shift+N')
    await until('the form', () => p.eval(`return document.querySelectorAll('dialog option').length>=4`))
    await fill('Where', 'box')
    await p.eval(`[...document.querySelectorAll('dialog .launchers label')].find(l=>l.querySelector('b').innerText==='Claude').click()`)
    await fill('Folder on the server', '~/app')
    await p.shot(path.join(shots, 'new-remote.png'))
    await click('Start', 'dialog')
    await until('the session', async () => /box\s+\+?\s*claude\s+On box/i.test(await p.eval(`return document.querySelector('aside nav').innerText`)))
    await p.eval(`bay.write(document.querySelector('[data-session][aria-current=true]').dataset.session,'drop\\r')`)
    await until('what to do', async () => /Disconnected from box\.\s*Reconnect/.test(await p.eval(`return document.querySelector('.banner')?.innerText??''`)))
    await p.shot(path.join(shots, 'disconnected.png'))
    await click('Reconnect')
    await until('it to run again', () => p.eval(`return !document.querySelector('.banner')`))

    await click('Live terminals', '.menu')
    await until('what runs', async () => { const t = await page(); const here = t.split(/Outside shellBay/i)[0]; return /In shellBay/i.test(here) && /locked\s+On locked in ~/i.test(here) && /claude\s+On box in ~\/app/i.test(here) && /Outside shellBay/i.test(t) && !/Looking/.test(t) })
    await p.shot(path.join(shots, 'live.png'))
    await click('Show', '.live')
    await until('the session', () => p.eval(`return !!document.querySelector('.term')`))
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
