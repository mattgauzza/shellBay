// The Browser tab: Matt's own Chrome kept over the side panel. A see-through stand-in plays Chrome, and a pretend helper plays shellBay's extension,
// so these never start Matt's Chrome, read his profiles or touch Chrome's registry keys.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import readline from 'node:readline'
import { EXE, endKeeper, engines, launch, newHome, until } from './drive.mjs'

const here = path.dirname(fileURLToPath(import.meta.url)), REG = `Software\\shellBayTest-${process.pid}`

async function start({ agents = false } = {}) {
  const home = newHome()
  // a pretend Claude that also notes the key shellBay gives its tools, so a test can act as its tools
  let claude = ''
  if (agents) {
    const e = engines(home), cmd = path.join(home, 'bin', 'claude.cmd')
    fs.writeFileSync(cmd, `@echo %SHELLBAY_SESSION% %SHELLBAY_BROWSER_KEY%>> "${path.join(home, 'keys.txt')}"\r\n` + fs.readFileSync(cmd, 'utf8'))
    claude = e.claude
  }
  fs.writeFileSync(path.join(home, 'Local State'), JSON.stringify({ profile: { last_used: 'Default', info_cache: { Default: { name: 'Main', user_name: 'me@example.com' }, 'Profile 2': { name: 'Work', user_name: '' } } } }))
  Object.assign(process.env, { SHELLBAY_CHROME: path.join(here, 'fake-chrome.cmd'), SHELLBAY_BROWSER_REG: REG, SHELLBAY_CHROME_STATE: path.join(home, 'Local State') })
  const app = await launch(home), p = await app.page()
  await until('the window', async () => /Start a session/.test(await p.text()))
  const host = spawn(EXE, ['--browser-host-test'], { env: { ...process.env, SHELLBAY_HOME: home }, stdio: 'ignore' })
  const file = path.join(home, 'pretend-chrome.json')
  // the stand-in must never be seen on Matt's screen, whatever shellBay does to it
  let shown = null
  const chrome = () => { try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); if (c.visible && c.alpha !== 0) shown ??= c; return c } catch { return null } }
  const tell = (what) => fs.writeFileSync(path.join(home, 'pretend-chrome.cmd'), what)
  const end = async () => {
    try { tell('close') } catch {}
    host.kill()
    // the window first: with it still there, it would start the keeper again
    app.killTree()
    await endKeeper(home).catch(() => {})
    try { execFileSync('reg', ['delete', `HKCU\\${REG}`, '/f'], { stdio: 'ignore' }) } catch {}
    assert.equal(shown, null, `the stand-in Chrome could be seen: ${JSON.stringify(shown)}`)
  }
  const keyOf = (id) => (fs.existsSync(path.join(home, 'keys.txt')) ? fs.readFileSync(path.join(home, 'keys.txt'), 'utf8') : '').split(/\r?\n/).map((l) => l.trim().split(' ')).find(([s, k]) => s === id && k)?.[1]
  return { home, app, p, chrome, tell, end, claude, keyOf, host }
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
      .catch(async () => assert.fail(`Chrome is at ${JSON.stringify(t.chrome())}, the tab says ${JSON.stringify(await t.p.eval('return await bay.browserState()'))}`))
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
    await until('the helper to end by itself', () => t.host.exitCode !== null, 20_000)
  } finally { await t.end() }
})

test('Removing shellBay takes the Browser tab out of the registry', async () => {
  const t = await start()
  const has = (key) => { try { execFileSync('reg', ['query', `HKCU\\${REG}\\${key}`], { stdio: 'ignore' }); return true } catch { return false } }
  try {
    assert.equal(await t.p.eval('return await bay.browserSetting(true)'), true)
    assert.ok(has('NativeMessagingHosts\\com.shellbay.browser'))
    // what the uninstaller runs
    execFileSync(EXE, ['--browser-off'], { env: { ...process.env, SHELLBAY_HOME: t.home }, windowsHide: true })
    assert.ok(!has('NativeMessagingHosts\\com.shellbay.browser'), 'the helper is gone')
    assert.ok(!fs.existsSync(path.join(t.home, 'browser-on')))
  } finally { await t.end() }
})

/** shellBay's tools as a chat's agent runs them, with that chat's key. */
function tools(t, id) {
  const p = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: t.home, SHELLBAY_SESSION: id, SHELLBAY_BROWSER_KEY: t.keyOf(id) }, stdio: ['pipe', 'pipe', 'inherit'] }), got = new Map()
  readline.createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
  let n = 0
  const call = (name, args = {}) => { const id = ++n; p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); return until(`${name} to answer`, () => got.get(id), 30_000).then((m) => m.result) }
  return { call, end: () => p.kill() }
}
const q = JSON.stringify
const tab = (p, name) => p.eval(`const b = [...document.querySelectorAll('.files .tab-row button')].find((b) => b.textContent === ${q(name)}); if (!b) return false; b.click(); return true`)
const pressed = (p) => p.eval(`return document.querySelector('.files .tab-row button[aria-pressed=true]')?.textContent ?? ''`)

test('The Browser tab opens Chrome over the panel, at least 560 wide, and an agent\'s click waits for Allow', async () => {
  const t = await start({ agents: true })
  try {
    assert.equal(await t.p.eval('return await bay.browserSetting(true)'), true)
    const s = await t.p.eval(`return await bay.ask('create',{command:${q(t.claude)},cwd:${q(t.home)}})`)
    await until('its key', () => t.keyOf(s.id))
    await until('its row', () => t.p.eval(`const b = document.querySelector('[data-session="${s.id}"]'); b?.click(); return !!b`))
    await until('the Browser tab', () => tab(t.p, 'Browser'))
    await until('the profiles', async () => /Main/.test(await t.p.text()) && /me@example\.com/.test(await t.p.text()))
    // Chrome won't be narrower than its toolbar needs, here 700 pixels: the panel makes room
    fs.writeFileSync(path.join(t.home, 'pretend-chrome-least'), String(Math.round(700 * await t.p.eval('return devicePixelRatio'))))
    await t.p.eval(`[...document.querySelectorAll('.browser button')].find((b) => b.textContent === 'Open Chrome here').click()`)
    const dpr = await t.p.eval('return devicePixelRatio')
    await until('Chrome over the panel', async () => {
      const r = await t.p.eval(`const r = document.querySelector('.browser-view')?.getBoundingClientRect(); return r && [r.left, r.top, r.width, r.height]`), c = t.chrome()
      // as wide as the view, or wider when the window is too small for Chrome's least width: then lined up on the panel's right edge
      return r && c && c.owner > 0 && c.visible && c.w >= Math.round(r[2] * dpr) - 2 && near([c.x + c.w, c.y, c.h], [c.ownerX + Math.round((r[0] + r[2]) * dpr), c.ownerY + Math.round(r[1] * dpr), Math.round(r[3] * dpr)])
    }, 15_000).catch(async () => assert.fail(`Chrome is at ${q(t.chrome())}, the view ${q(await t.p.eval(`const r = document.querySelector('.browser-view')?.getBoundingClientRect(); return r && [r.left, r.top, r.width, r.height]`))}, the panel ${await t.p.eval(`return document.querySelector('.files').style.width`)}, state ${q(await t.p.eval('return await bay.browserState()'))}`))
    assert.ok(await t.p.eval(`return parseFloat(document.querySelector('.files').style.width)`) >= 700, 'the panel asks for room for Chrome')
    // a menu over the page puts Chrome out of the way
    await t.p.eval(`document.body.dataset.over = '1'`)
    await until('Chrome steps aside', () => t.chrome().visible === false)
    await t.p.eval(`delete document.body.dataset.over`)
    await until('Chrome back', () => t.chrome().visible === true)

    const a = tools(t, s.id)
    const opened = await a.call('browser_open', { url: 'https://example.com/' })
    assert.equal(opened.isError, false, opened.content[0].text)
    const clicked = a.call('browser_click', { number: 1 })
    await until('the card', async () => /Click link "Buy" on example\.com\?/.test(await t.p.text()), 15_000)
    await t.p.eval(`[...document.querySelectorAll('.browser-ask button')].find((b) => b.textContent === 'Allow').click()`)
    const r = await clicked
    assert.equal(r.isError, false, r.content[0].text)
    assert.match(r.content[0].text, /Clicked link "Buy"/)
    await until('the card gone', async () => !/Click link "Buy"/.test(await t.p.text()))
    const asked = fs.readFileSync(path.join(t.home, 'pretend-chrome.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    assert.ok(asked.some((m) => m.cmd === 'click' && !m.check && m.chat === s.id && m.expect?.target === 'link "Buy"'), 'it clicked what was allowed, as this chat')
    a.end()
  } finally { await t.end() }
})

test('A chat Matt is not looking at opens the browser without taking the view away', async () => {
  const t = await start({ agents: true })
  try {
    assert.equal(await t.p.eval('return await bay.browserSetting(true)'), true)
    const a = await t.p.eval(`return await bay.ask('create',{command:${q(t.claude)},cwd:${q(t.home)}})`)
    const b = await t.p.eval(`return await bay.ask('create',{command:${q(t.claude)},cwd:${q(t.home)}})`)
    await until('their keys', () => t.keyOf(a.id) && t.keyOf(b.id))
    await until('a picked', () => t.p.eval(`const r = document.querySelector('[data-session="${a.id}"]'); r?.click(); return r?.getAttribute('aria-current') === 'true'`))
    await until('the Files tab', () => tab(t.p, 'Files'))
    const other = tools(t, b.id)
    const r = await other.call('browser_open', { url: 'https://example.com/' })
    assert.equal(r.isError, false, r.content[0].text)
    assert.equal(await pressed(t.p), 'Files', 'still on what Matt was looking at')
    assert.equal(await t.p.eval(`return document.querySelector('[data-session="${a.id}"]').getAttribute('aria-current')`), 'true')
    assert.match(await t.p.eval(`return document.querySelector('[data-session="${b.id}"]').textContent`), /Using the browser|Done|Idle/)
    other.end()
  } finally { await t.end() }
})

test('Closing a chat while its click waits for Allow takes the card away and answers no', async () => {
  const t = await start({ agents: true })
  try {
    await opened(t)
    const s = await t.p.eval(`return await bay.ask('create',{command:${q(t.claude)},cwd:${q(t.home)}})`)
    await until('its key', () => t.keyOf(s.id))
    const a = tools(t, s.id)
    assert.equal((await a.call('browser_open', { url: 'https://example.com/' })).isError, false)
    const clicked = a.call('browser_click', { number: 1 })
    const saved = () => JSON.parse(fs.readFileSync(path.join(t.home, 'sessions.json'), 'utf8')).find?.((x) => x.id === s.id) ?? JSON.parse(fs.readFileSync(path.join(t.home, 'sessions.json'), 'utf8')).sessions?.find((x) => x.id === s.id)
    await until('the card', () => saved()?.browserAsk, 15_000)
    await t.p.eval(`return await bay.ask('close',{id:${q(s.id)}})`)
    const r = await Promise.race([clicked, new Promise((ok) => setTimeout(() => ok(null), 8000))])
    assert.ok(r, 'the click was answered')
    assert.match(r.content[0].text, /didn't allow/)
    await until('no card and not using the browser', () => { const x = saved(); return x && !x.browserAsk && !x.browsing })
    a.end()
  } finally { await t.end() }
})

test('After the keeper restarts, the panel is still the browser agents use', async () => {
  const t = await start()
  try {
    await opened(t)
    assert.notEqual(await t.p.eval(`return await bay.ask('browser-panel',{})`), null)
    await endKeeper(t.home)
    await until('the keeper back with the panel', async () => (await t.p.eval(`try { return await bay.ask('browser-panel',{}) } catch { return null }`)) !== null, 30_000)
  } finally { await t.end() }
})

test('Chrome\'s helper finds shellBay from where Chrome found it, not from Chrome\'s own settings', async () => {
  const t = await start()
  // Chrome starts the helper with its own environment: no SHELLBAY_HOME, and the usual data folder is a decoy here
  const decoy = fs.mkdtempSync(path.join(os.tmpdir(), 'shellbay-decoy-'))
  try {
    assert.equal(await t.p.eval('return await bay.browserSetting(true)'), true)
    t.host.kill()
    const env = { ...process.env, LOCALAPPDATA: decoy }; delete env.SHELLBAY_HOME
    const h = spawn(EXE, ['--browser-host-test'], { env, stdio: 'ignore' })
    try {
      const s = await t.p.eval(`return await bay.browserOpen('Default')`)
      assert.equal(s.state, 'in-panel', 'the helper reached this shellBay')
      assert.deepEqual(fs.readdirSync(decoy), [], 'nothing went to the usual data folder')
    } finally { h.kill() }
  } finally { await t.end(); fs.rmSync(decoy, { recursive: true, force: true }) }
})

test('A Chrome window that opens maximised goes into the panel, and is maximised again when given back', async () => {
  const t = await start()
  try {
    fs.writeFileSync(path.join(t.home, 'pretend-chrome-maximized'), '')
    const { at } = await opened(t)
    await until('in the panel, not maximised', () => { const c = t.chrome(); return c && c.owner > 0 && !c.maximized && near([c.x, c.y, c.w, c.h], at(c)) }, 10_000).catch(() => assert.fail(`Chrome is at ${JSON.stringify(t.chrome())}`))
    await new Promise((r) => setTimeout(r, 1500))
    assert.equal(await t.p.eval('return (await bay.browserState()).state'), 'in-panel', 'not popped out')
    await t.p.eval('return await bay.browserRelease()')
    await until('maximised again', () => t.chrome()?.maximized === true && t.chrome().owner === 0, 10_000)
  } finally { await t.end() }
})

test('A Chrome window that is minimised goes into the panel all the same', async () => {
  const t = await start()
  try {
    fs.writeFileSync(path.join(t.home, 'pretend-chrome-minimized'), '')
    const { at } = await opened(t)
    await until('in the panel', () => { const c = t.chrome(); return c && c.owner > 0 && near([c.x, c.y, c.w, c.h], at(c)) }, 10_000).catch(() => assert.fail(`Chrome is at ${JSON.stringify(t.chrome())}`))
    await new Promise((r) => setTimeout(r, 1500))
    assert.equal(await t.p.eval('return (await bay.browserState()).state'), 'in-panel', 'not popped out')
  } finally { await t.end() }
})

test('Chrome keeping to its least width is not taken as Matt moving it', async () => {
  const t = await start()
  try {
    const dpr = await t.p.eval('return devicePixelRatio')
    // wider than the 500 pixel place opened() gives it
    fs.writeFileSync(path.join(t.home, 'pretend-chrome-least'), String(Math.round(560 * dpr)))
    await opened(t)
    await until('placed', () => t.chrome()?.owner > 0, 10_000)
    await new Promise((r) => setTimeout(r, 2000))
    assert.equal(await t.p.eval('return (await bay.browserState()).state'), 'in-panel', `not popped out: ${JSON.stringify(t.chrome())}`)
  } finally { await t.end() }
})

test('With shellBay\'s window closed, browser tools say so', async () => {
  const t = await start({ agents: true })
  try {
    const s = await t.p.eval(`return await bay.ask('create',{command:${q(t.claude)},cwd:${q(t.home)}})`)
    await until('its key', () => t.keyOf(s.id))
    t.host.kill()
    t.app.killTree()
    const a = tools(t, s.id)
    const r = await a.call('browser_open', { url: 'https://example.com/' })
    assert.equal(r.isError, true)
    assert.equal(r.content[0].text, "shellBay's window is closed, so the browser isn't there. Ask the person to open shellBay.")
    a.end()
  } finally { await t.end() }
})
