import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { EXE, alive, endKeeper, launch, newHome, until } from './drive.mjs'

/** The program as the installer puts it in place. */
function install(dir, when) {
  fs.mkdirSync(path.join(dir, 'conpty'), { recursive: true })
  const exe = path.join(dir, 'shellbay-app.exe')
  // Windows lets go of a program a moment after it has ended
  for (let i = 0; ; i++) { try { fs.copyFileSync(EXE, exe); break } catch (e) { if (i > 300) { let held = ''; try { held = execFileSync('powershell', ['-NoProfile', '-Command', `Get-Process | Where-Object { $_.Path -like '${dir}*' -or $_.Path -eq '${EXE}' } | ForEach-Object { "$($_.Id) $($_.Path)" }`], { encoding: 'utf8', windowsHide: true }) } catch {} e.message += ` (installing ${when}; still running from there: ${held.trim() || 'nothing'})`; throw e } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50) } }
  fs.utimesSync(exe, when, when); fs.writeFileSync(path.join(dir, 'uninstall.exe'), '')
  for (const f of ['conpty.dll', 'OpenConsole.exe']) fs.copyFileSync(path.join(path.dirname(EXE), 'conpty', f), path.join(dir, 'conpty', f))
  return exe
}
const keeperOf = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid } catch { return 0 } }

test('an update leaves sessions running, and its own keeper takes over when they have ended', async () => {
  const home = newHome(), dir = path.join(home, 'program'), exe = install(dir, 1_700_000_000)
  let app = await launch(home, exe)
  try {
    let p = await app.page()
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:'ping -t 127.0.0.1',cwd:${JSON.stringify(home)}})`)
    await until('the session', async () => /Running/.test(await p.text()))
    const first = keeperOf(home)
    app.killTree(); p.close()
    await until('the window to end', () => !alive(app.pid))

    install(dir, 1_700_000_100) // fails when anything still runs from there
    app = await launch(home, exe); p = await app.page()
    await until('the same session', async () => /ping[\s\S]*Running/.test(await p.text()))
    assert.equal(keeperOf(home), first)
    // it knows which version holds the sessions
    assert.deepEqual(await p.eval(`return await bay.keeperAge()`), { version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version, old: false })
    // the old keeper's copy, and the new one, which the history starts again from
    assert.equal(fs.readdirSync(path.join(home, 'keeper')).length, 2)
    await p.eval(`const s=document.querySelector('[data-session]').dataset.session; await bay.ask('forget',{id:s})`)
    await until('the new keeper', () => { const k = keeperOf(home); return k && k !== first && !alive(first) }, 25_000)
    await until('it to be connected', async () => !/Connecting/.test(await p.text()))
    p.close(); app.killTree()

    const last = keeperOf(home)
    execFileSync(exe, ['--quit'], { env: { ...process.env, SHELLBAY_HOME: home } })
    assert.ok(!alive(last)); assert.ok(!fs.existsSync(path.join(home, 'keeper')))
  } finally { app.killTree(); await endKeeper(home) }
})
