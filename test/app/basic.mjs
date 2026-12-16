import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const SERVER = `node -e "console.log('up at http://localhost:5199/');setInterval(()=>console.log('beat '+Date.now()),300)"`
const termText = (p) => p.eval(`const t=window.shellbayTerminal;if(!t)return '';const b=t.buffer.active;let o='';for(let i=0;i<b.length;i++)o+=b.getLine(i).translateToString(true)+'\\n';return o`)

test('sessions run, are listed by project, and survive the app being ended with its children', async () => {
  const home = newHome(), app = await launch(home)
  try {
    let p = await app.page()
    await until('the empty window', async () => /Start a session/.test(await p.text()))
    await p.shot(path.join(shots, 'empty.png'))
    const start = (command) => p.eval(`return (await bay.ask('create',{command:${JSON.stringify(command)},cwd:${JSON.stringify(process.cwd())}})).id`)
    const shell = await start(''), server = await start(SERVER)
    await until('both in the list', async () => { const t = await p.text(); return /PowerShell/.test(t) && /Running/.test(t) && /shellbay/i.test(t) })
    await p.eval(`document.querySelector('[data-session="${shell}"]').click()`)
    await until('a prompt', async () => /PS .*>/.test(await termText(p)))
    await p.type('echo hi-there'); await p.key('Enter')
    await until('the echo', async () => /\nhi-there/.test(await termText(p)))
    await p.key('Ctrl+Tab')
    await until('the server output', async () => /beat \d+/.test(await termText(p)))
    assert.match(await p.text(), /localhost:5199/)
    await p.shot(path.join(shots, 'sessions.png'))
    await p.key('Ctrl+b'); await sleep(300); await p.shot(path.join(shots, 'collapsed.png'))
    p.close(); app.killTree()

    const again = await launch(home)
    try {
      p = await again.page()
      await until('both still there', async () => /PowerShell/.test(await p.text()) || (await p.eval(`return document.querySelectorAll('[data-session]').length`)) === 2)
      const before = await p.eval(`document.querySelector('[data-session="${server}"]').click()`)
      await until('its output to go on', async () => /up at/.test(await termText(p)) && /beat/.test(await termText(p)))
      await p.eval(`document.querySelector('[data-session="${shell}"]').click()`)
      await until('the earlier command', async () => /\nhi-there/.test(await termText(p)))
      p.close()
    } finally { again.killTree() }
  } finally { app.killTree(); await endKeeper(home) }
})
