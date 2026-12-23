import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import readline from 'node:readline'
import { EXE, endKeeper, engines, launch, newHome, until } from './drive.mjs'

test('A Codex chat sends a Claude chat a message with shellBay\'s tools: it arrives, and the list joins the two', async () => {
  const home = newHome(), { claude, codex, log } = engines(home)
  let app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    const a = await p.eval(`return await bay.ask('create',{command:${q(codex)},cwd:${q(home)}})`)
    const b = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    await until('both to start', () => /app-server/.test(told()) && /--input-format/.test(told()))
    await p.eval(`await bay.ask('rename',{id:${q(b.id)},title:'Painter'})`)
    await until('a chat id for each', () => p.eval(`return document.querySelectorAll('[data-chat]').length >= 2`))

    const tools = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: a.id }, stdio: ['pipe', 'pipe', 'inherit'] }), got = new Map()
    readline.createInterface({ input: tools.stdout }).on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
    tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { to: 'Painter', message: 'Read the FOR CODEX part of LOOP.md' } } }) + '\n')
    await until('it sent', () => got.has(1))
    assert.equal(got.get(1).result.isError, false, got.get(1).result.content[0].text)
    tools.kill()

    await until('it arrived', () => /FOR CODEX part of LOOP\.md/.test(told()))
    await until('the two joined in the list', () => p.eval(`return document.querySelectorAll('.links path').length`).then((n) => n === 1))

    // a window opened while the two still talk draws the line as its list first appears
    app.killTree()
    app = await launch(home)
    const again = await app.page()
    await until('the list again', async () => /Painter/.test(await again.text()))
    assert.doesNotMatch(await again.text(), /ran into a problem/)
    await until('the two joined again', () => again.eval(`return document.querySelectorAll('.links path').length`).then((n) => n === 1))
  } finally { app.killTree(); await endKeeper(home) }
})
