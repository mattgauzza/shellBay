import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = path.resolve('out/shots')

test('a chat that something ended comes back by itself, and one that stopped is dim until a key is pressed', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), q = JSON.stringify, ID = '00000001-0000-4000-8000-000000000000'
  for (const d of [shop, path.join(home, 'c', 'projects', 'a')]) fs.mkdirSync(d, { recursive: true })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  fs.writeFileSync(path.join(home, 'c', 'projects', 'a', `${ID}.jsonl`), JSON.stringify({ type: 'user', entrypoint: 'cli', cwd: shop, timestamp: new Date().toISOString(), message: { content: 'Why is the total off?' } }) + '\n')
  fs.writeFileSync(path.join(home, 'agent.mjs'), `process.stdin.setRawMode?.(true); process.stdin.on('data', (d) => String(d).includes('q') && process.exit(3)); console.log('SHELL ' + process.ppid + ' .'); setInterval(() => {}, 1000)`)
  fs.writeFileSync(path.join(home, 'claude.ps1'), `& node '${path.join(home, 'agent.mjs')}'\nexit $LASTEXITCODE`)
  const app = await launch(home)
  try {
    const p = await app.page(), screen = () => p.eval(`const b=window.shellbayTerminal?.buffer.active;let s='';if(b)for(let i=0;i<b.length;i++)s+=b.getLine(i).translateToString(true)+'\\n';return s`)
    const shell = async () => [...(await screen()).matchAll(/SHELL (\d+) \./g)].at(-1)?.[1], dim = () => p.eval(`return getComputedStyle(document.querySelector('.term .screen')).opacity`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`const s=await bay.ask('create',{command:${q(`& '${path.join(home, 'claude.ps1')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Cart total'});setTimeout(()=>document.querySelector('[data-session]').click(),200)`)
    const first = await until('it to run', shell, 40_000)
    assert.equal(await dim(), '1')
    await sleep(16_000)
    execFileSync('taskkill', ['/PID', first, '/F'], { stdio: 'ignore' })
    await until('what happened', async () => /Cart total stopped unexpectedly, so it was opened again/.test(await p.text()))
    const second = await until('it to run again', async () => { const n = await shell(); return n !== first && n }, 40_000)
    assert.ok(second); assert.doesNotMatch(await p.text(), /Press a key/)
    // ended by the person
    await p.eval(`document.querySelector('.term textarea').focus()`)
    await p.key('q')
    await until('it to say so', async () => /This stopped with code 3\. Press a key to continue\./.test(await p.text()))
    await until('it to be dim', async () => (await dim()) === '0.45')
    await p.shot(path.join(shots, 'stopped.png'))
    await sleep(1500); assert.match(await p.text(), /Press a key/, 'it is left alone')
    await p.eval(`document.querySelector('.term textarea').focus()`)
    await p.key('x')
    await until('it to go on', async () => { const n = await shell(); return n && n !== second && (await dim()) === '1' }, 40_000)
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
