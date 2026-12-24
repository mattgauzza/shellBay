// The Browser tab: Matt's own Chrome kept over the side panel. A see-through stand-in plays Chrome, and a pretend helper plays shellBay's extension,
// so these never start Matt's Chrome, read his profiles or touch Chrome's registry keys.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXE, endKeeper, launch, newHome, until } from './drive.mjs'

const here = path.dirname(fileURLToPath(import.meta.url)), REG = `Software\\shellBayTest-${process.pid}`

async function start() {
  const home = newHome()
  fs.writeFileSync(path.join(home, 'Local State'), JSON.stringify({ profile: { last_used: 'Default', info_cache: { Default: { name: 'Main', user_name: 'me@example.com' }, 'Profile 2': { name: 'Work', user_name: '' } } } }))
  Object.assign(process.env, { SHELLBAY_CHROME: path.join(here, 'fake-chrome.cmd'), SHELLBAY_BROWSER_REG: REG, SHELLBAY_CHROME_STATE: path.join(home, 'Local State') })
  const app = await launch(home), p = await app.page()
  await until('the window', async () => /Start a session/.test(await p.text()))
  const host = spawn(EXE, ['--browser-host-test'], { env: { ...process.env, SHELLBAY_HOME: home }, stdio: 'ignore' })
  const file = path.join(home, 'pretend-chrome.json')
  const chrome = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
  const tell = (what) => fs.writeFileSync(path.join(home, 'pretend-chrome.cmd'), what)
  const end = async () => {
    try { tell('close') } catch {}
    host.kill()
    await endKeeper(home).catch(() => {})
    app.killTree()
    try { execFileSync('reg', ['delete', `HKCU\\${REG}`, '/f'], { stdio: 'ignore' }) } catch {}
  }
  return { home, app, p, chrome, tell, end }
}

/** Opens the panel's Chrome and places it at 100,50 500×400 in the window. */
async function opened(t) {
  assert.equal(await t.p.eval('return await bay.browserSetting(true)'), true)
  const s = await t.p.eval(`return await bay.browserOpen('Default')`)
  assert.equal(s.state, 'in-panel', 'the pretend extension reported the window')
  await t.p.eval('bay.browserPlace(100, 50, 500, 400, true)')
  const dpr = await t.p.eval('return devicePixelRatio')
  const at = (c) => [c.ownerX + Math.round(100 * dpr), c.ownerY + Math.round(50 * dpr), Math.round(500 * dpr), Math.round(400 * dpr)]
  return { dpr, at }
}
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2)

test('Chrome sticks over the panel and follows shellBay when it moves; hiding the panel hides it', async () => {
  const t = await start()
  try {
    const { at } = await opened(t)
    await until('Chrome over the panel', () => { const c = t.chrome(); return c && c.owner !== 0 && c.visible && near([c.x, c.y, c.w, c.h], at(c)) }, 10_000)
      .catch(() => assert.fail(`Chrome is at ${JSON.stringify(t.chrome())}`))
    const was = t.chrome().ownerX
    t.tell('move-owner')
    await until('it to follow', () => { const c = t.chrome(); return c.ownerX !== was && near([c.x, c.y, c.w, c.h], at(c)) }, 10_000)
      .catch(() => assert.fail(`after the move Chrome is at ${JSON.stringify(t.chrome())}`))
    await t.p.eval('bay.browserPlace(100, 50, 500, 400, false)')
    await until('it hidden', () => t.chrome().visible === false)
    await t.p.eval('bay.browserPlace(100, 50, 500, 400, true)')
    await until('it back', () => t.chrome().visible === true)
  } finally { await t.end() }
})

test('Maximising Chrome pops it out of the panel, and Back in the panel sticks it back', async () => {
  const t = await start()
  try {
    await opened(t)
    await until('Chrome owned', () => t.chrome()?.owner > 0)
    t.tell('maximize')
    await until('it popped out', async () => t.chrome().owner === 0 && (await t.p.eval('return (await bay.browserState()).state')) === 'popped', 10_000)
    assert.equal((await t.p.eval('return await bay.browserBack()')).state, 'in-panel')
    await until('it owned again', () => t.chrome().owner > 0)
  } finally { await t.end() }
})

test('Closing shellBay\'s window gives Chrome back where it was', async () => {
  const t = await start()
  try {
    await opened(t)
    await until('Chrome moved into the panel', () => { const c = t.chrome(); return c && c.owner > 0 && (c.x !== 200 || c.y !== 200) })
    await t.p.eval(`bay.window('close')`).catch(() => {})
    await until('Chrome given back', () => { const c = t.chrome(); return c.owner === 0 && c.visible && c.x === 200 && c.y === 200 }, 10_000)
      .catch(() => assert.fail(`Chrome is at ${JSON.stringify(t.chrome())}`))
  } finally { await t.end() }
})

test('Turning the Browser tab off removes what it put in the registry', async () => {
  const t = await start()
  const has = (key) => { try { execFileSync('reg', ['query', `HKCU\\${REG}\\${key}`], { stdio: 'ignore' }); return true } catch { return false } }
  try {
    assert.equal(await t.p.eval('return await bay.browserSetting(true)'), true)
    assert.ok(has('NativeMessagingHosts\\com.shellbay.browser'), 'the helper is registered')
    assert.ok(fs.readdirSync(path.join(t.home)).includes('browser-host.json'))
    const ext = execFileSync('reg', ['query', `HKCU\\${REG}\\Extensions`], { encoding: 'utf8' })
    assert.match(ext, /Extensions\\[a-p]{32}/, 'the extension is offered')
    assert.equal(await t.p.eval('return await bay.browserSetting(false)'), false)
    assert.ok(!has('NativeMessagingHosts\\com.shellbay.browser'))
    assert.doesNotMatch(execFileSync('reg', ['query', `HKCU\\${REG}`, '/s'], { encoding: 'utf8' }).toString(), /[a-p]{32}/)
    assert.ok(!fs.existsSync(path.join(t.home, 'browser-on')))
  } finally { await t.end() }
})
