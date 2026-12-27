import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), id = (n) => `0000000${n}-0000-4000-8000-000000000000`

test('what an agent started is under it, and two agents that talk are joined', async () => {
  const home = newHome(), shop = path.join(home, 'storefront'), claude = path.join(home, 'c'), chats = path.join(claude, 'projects', 'a'), q = JSON.stringify
  for (const d of [path.join(shop, '.git'), path.join(chats, id(1), 'subagents'), path.join(claude, 'sessions')]) fs.mkdirSync(d, { recursive: true })
  const lines = (all) => all.map((l) => q(l)).join('\n') + '\n', log = (n) => path.join(chats, `${id(n)}.jsonl`)
  const runs = [1, 2, 3].map(() => spawn('ping', ['-n', '200', '127.0.0.1'], { stdio: 'ignore' })), titles = ['Fix cart total', 'Write the reports', 'Refund emails']
  const began = (pid) => execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.ToFileTimeUtc()`], { windowsHide: true }).toString().trim()
  titles.forEach((title, i) => {
    const n = i + 1, name = title
    fs.writeFileSync(log(n), lines([{ type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'hi' } }, { type: 'ai-title', aiTitle: title }]))
    fs.writeFileSync(path.join(claude, 'sessions', `${n}.json`), q({ pid: runs[i].pid, procStart: began(runs[i].pid), sessionId: id(n), name, status: 'idle', entrypoint: 'cli', startedAt: Date.now(), updatedAt: Date.now(), messagingSocketPath: `\\\\.\\pipe\\LOCAL\\cc-msg-${n}` }))
  })
  // only what it starts says whose it is, as with a script in Git Bash
  fs.writeFileSync(path.join(shop, 'server.mjs'), `import { spawn } from 'node:child_process'\nspawn(process.execPath,['listen.mjs'],{stdio:'ignore',windowsHide:true,env:{...process.env,CLAUDE_CODE_SESSION_ID:'${id(1)}'}}).on('exit',()=>process.exit())`)
  fs.writeFileSync(path.join(shop, 'listen.mjs'), `import http from 'node:http'\nimport fs from 'node:fs'\nhttp.createServer((q,s)=>s.end('hi')).listen(0,'127.0.0.1')\nsetTimeout(()=>process.exit(),180000)\nsetInterval(()=>{if(!fs.existsSync('listen.mjs'))process.exit()},1000)`)
  // a shell of the agent starts it and ends. It ends when the test's home is deleted, or after three minutes
  execFileSync('powershell', ['-NoProfile', '-Command', `Start-Process node -ArgumentList server.mjs -WindowStyle Hidden -WorkingDirectory '${shop}'`], { stdio: 'ignore', windowsHide: true, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'CLAUDE_CODE_SESSION_ID')) })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const app = await launch(home)
  try {
    const p = await app.page(), under = (n) => p.eval(`return document.querySelector('[data-chat="${id(n)}"]')?.closest('.item').querySelector('.helpers')?.innerText ?? ''`)
    const row = (n) => p.eval(`return document.querySelector('[data-chat="${id(n)}"]')?.innerText ?? ''`), joined = () => p.eval(`return document.querySelectorAll('.links path').length`)
    await until('the server under the one that started it', async () => /1 program\s+node server\.mjs\s+Port \d+/.test(await under(1))).catch(async (e) => { throw new Error(`${e.message}: ${await p.text()}`) })
    assert.equal(await under(2), '')
    assert.equal(await p.eval(`return [...document.querySelectorAll('aside nav button')].filter(b=>b.innerText.includes('server.mjs')).length`), 1, 'it is there once')
    // folded, and open again
    const fold = () => p.eval(`document.querySelector('.branch').click()`)
    await fold(); await until('it to fold', async () => (await under(1)).trim() === '1 program')
    await fold(); await until('it to open', async () => /server\.mjs/.test(await under(1)))
    await p.eval(`document.querySelector('.helper.runs').click()`)
    await until('its page', async () => /server\.mjs[\s\S]*Port \d+/.test(await p.eval(`return document.querySelector('.program-page')?.innerText ?? ''`)))

    assert.equal(await joined(), 0)
    const says = (from, to, said, ago = 0) => fs.appendFileSync(log(to), lines([{ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(Date.now() - ago).toISOString(), content: `<cross-session-message from="uds:\\\\.\\pipe\\LOCAL\\cc-msg-${from}" from-name="${titles[from - 1]}" from-mode="prompting">\n${said}\n</cross-session-message>` }]))
    says(2, 3, 'That was long ago', 3_600_000); says(1, 3, 'Which orders have a refund?')
    await until('both to say it', async () => /Talking with Refund emails/.test(await row(1)) && /Talking with Fix cart total/.test(await row(3)))
    assert.doesNotMatch(await row(2), /Talking/)
    await until('the line', async () => await joined() === 1)
    await sleep(300)
    // from one dot to the other
    const off = await p.eval(`const r=document.querySelector('.links path').getBoundingClientRect(),d=[1,3].map(n=>document.querySelector('[data-chat="0000000'+n+'-0000-4000-8000-000000000000"] .dot').getBoundingClientRect()).map(d=>d.top+d.height/2).sort((a,b)=>a-b);return [r.top-d[0],r.bottom-d[1]].map(Math.abs)`)
    assert.ok(off.every((o) => o <= 2), q(off))
    await p.shot(path.join(shots, 'tree.png'))
    await p.eval(`document.querySelector('.fold').click()`)
    await until('no line to a row that is not there', async () => await joined() === 0)
    p.close()
  } finally {
    runs.forEach((r) => r.kill()); app.killTree(); await endKeeper(home)
  }
})
