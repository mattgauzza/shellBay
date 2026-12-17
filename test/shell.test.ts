import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { client, newHome, sleep, until } from './helpers.ts'

test('sessions run in a PowerShell of their own, not in the container that all Store ones share', async () => {
  const c = await client(newHome())
  const id = await c.start('$p=(Get-Process -Id $PID).Path; "AT[$p] V[$($PSVersionTable.PSVersion.Major)]"')
  await until('its answer', () => c.has(id, /V\[\d+\]/), 60_000)
  assert.doesNotMatch(c.text.get(id)!.replace(/\s/g, ''), /WindowsApps/)
  await c.quit()
})

test('a chat that something else ended counts as cut off, and one the person ended does not', async () => {
  const home = newHome(), c = await client(home)
  fs.writeFileSync(path.join(home, 'agent.mjs'), `process.stdin.setRawMode?.(true); process.stdin.on('data', () => process.exit(3)); console.log('SHELL ' + process.ppid + ' .')`)
  fs.writeFileSync(path.join(home, 'claude.ps1'), `& node '${path.join(home, 'agent.mjs')}'\nexit $LASTEXITCODE`)
  const [a, b] = [await c.start('.\\claude.ps1', home), await c.start('.\\claude.ps1', home)]
  await until('both', () => c.has(a, /SHELL \d+ \./) && c.has(b, /SHELL \d+ \./), 40_000)
  await sleep(16_000)
  execFileSync('taskkill', ['/PID', /SHELL (\d+)/.exec(c.text.get(a)!)![1], '/F'], { stdio: 'ignore' })
  c.peer.send({ t: 'write', id: b, data: 'x' })
  await until('both to end', () => [a, b].every((i) => c.sessions.get(i)!.status === 'ended'))
  assert.deepEqual([a, b].map((i) => [c.sessions.get(i)!.interrupted, c.sessions.get(i)!.exitCode ?? null]), [[true, null], [false, 3]])
  await c.quit()
})

test('an agent that is replacing itself is waited for', async () => {
  const home = newHome(), c = await client(home)
  const id = await c.start('.\\claude.ps1', home)
  await until('it to say so', () => c.has(id, /keeps\s+trying/i), 60_000)
  fs.writeFileSync(path.join(home, 'claude.ps1'), `"STARTED with $($args.Count)"`)
  await until('it to start', () => c.has(id, /STARTED with [1-9]/))
  assert.doesNotMatch(c.text.get(id)!, /not recognized/)
  await c.quit()
})
