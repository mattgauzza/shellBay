import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')

test('The commands an agent runs now are under its session, and go when they end', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), id = '00000001-0000-4000-8000-000000000000', logs = path.join(home, 'c', 'projects', 'a')
  fs.mkdirSync(shop); fs.mkdirSync(logs, { recursive: true })
  Object.assign(process.env, { SHELLBAY_HISTORY: '0', CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  // a stand-in for Claude, with the same name, that starts a command in each of its two ways
  fs.copyFileSync(process.execPath, path.join(home, 'claude.exe'))
  const ask = (tool, command, at) => JSON.stringify({ type: 'assistant', timestamp: at.toISOString(), message: { content: [{ type: 'tool_use', id: tool, name: 'PowerShell', input: { command } }] } })
  fs.writeFileSync(path.join(logs, `${id}.jsonl`), [ask('a', 'Get-Date', new Date(Date.now() - 9e5)), JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'today' }] } }), ask('b', 'Start-Sleep 100; quickmail sync --token abc123', new Date(Date.now() - 6e4))].join('\n') + '\n')
  fs.writeFileSync(path.join(home, 'stand-in.mjs'), `import { spawn } from 'node:child_process'
    const env = { ...process.env, CLAUDE_CODE_SESSION_ID: '${id}' }, at = { env, stdio: 'ignore', windowsVerbatimArguments: true }
    spawn('cmd.exe', ['/d /s /c "powershell -NoProfile -Command "$x = $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT; Start-Sleep 90" > "${home.replaceAll('\\', '\\\\')}\\\\x.output" 2>&1"'], at)
    const bash = 'C:/Program Files/Git/bin/bash.exe'
    spawn(bash, [\`-c "true && { eval 'cd / && sleep 25; echo '\\\\"'\\\\"'bye'\\\\"'\\\\"'' < /dev/null; } && { true; }"\`], { ...at, argv0: '"' + bash + '"' })
    setTimeout(() => {}, 12e4)`)
  const app = await launch(home)
  try {
    const p = await app.page(), list = () => p.eval(`return document.querySelector('aside nav').innerText`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:${JSON.stringify(`& '${path.join(home, 'claude.exe')}' '${path.join(home, 'stand-in.mjs')}'`)},cwd:${JSON.stringify(shop)}})`)
    await until('both commands', async () => { const t = await list(); return /2 programs/.test(t) && /Start-Sleep 100; quickmail sync --token …/.test(t) && /sleep 25; echo 'bye'/.test(t) }, 25_000).catch(async (e) => { throw new Error(`${e.message}: ${await list()}`) })
    assert.doesNotMatch(await list(), /Get-Date|abc123|cd \//)
    await p.shot(path.join(shots, 'commands.png'))
    await until('the short one to go', async () => { const t = await list(); return /1 program\b/.test(t) && !/sleep 25/.test(t) }, 30_000)
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
