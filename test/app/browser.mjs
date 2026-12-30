// The Browser tab: a browser built into shellBay's window, with sign-ins of its own, that agents drive through their tools.
// Its pages come from a server these tests run, so nothing here reaches the internet, Matt's Chrome or his sign-ins.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { EXE, endKeeper, engines, launch, newHome, sleep, until } from './drive.mjs'

// ---- the pages
let server, site = ''
const hits = {}
const PAGES = {
  '/': '<title>Home</title><p>Welcome home</p>',
  '/link-out': '<title>Links</title><p>Somewhere else</p><a href="/next">Next</a>',
  '/next': '<title>Next</title><p>The next page</p>',
  '/form': '<title>Sign in</title><input name="user" placeholder="Name" value="matt"><input type="password" name="pass" value="hunter2"><button>Sign in</button>',
  '/long': '<title>A very long page title that could never fit in one tab of the side panel</title><p>Long</p>',
  '/other': '<title>Other</title><p>Another page</p><a href="/next">Onward</a>',
}
before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    hits[url.pathname] = (hits[url.pathname] ?? 0) + 1
    if (url.pathname === '/file.txt') { res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="file.txt"' }); res.end('a file'); return }
    if (url.pathname === '/search') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>Search</title><p>${url.searchParams.get('q')}</p>`); return }
    // a page that starts and never finishes
    if (url.pathname === '/slow') { res.writeHead(200, { 'content-type': 'text/html' }); res.write('<title>Slow</title><p>Still coming'); return }
    if (url.pathname === '/cookie-set') { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'signed=yes; Max-Age=86400; Path=/' }); res.end('<title>Signed in</title><p>Signed in</p>'); return }
    if (url.pathname === '/cookie-read') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>Who</title><p>cookie:${req.headers.cookie ?? 'none'}</p>`); return }
    const page = PAGES[url.pathname]
    if (!page) { res.writeHead(404); res.end('no'); return }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(page)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  site = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.closeAllConnections?.(); server.close() })

// ---- shellBay, with pretend agents that note the key shellBay gives their tools, so a test can act as a chat's tools
async function start() {
  const home = newHome(), e = engines(home), cmd = path.join(home, 'bin', 'claude.cmd')
  // searches go to the test server, and downloads into the test's own folder
  Object.assign(process.env, { SHELLBAY_SEARCH: `${site}/search?q=`, SHELLBAY_DOWNLOADS: path.join(home, 'downloads') })
  // each start with a key writes a file of its own: two starts appending to one file at once can lose a line
  fs.writeFileSync(cmd, `@if not "%SHELLBAY_BROWSER_KEY%"=="" echo %SHELLBAY_BROWSER_KEY%> "${path.join(home, 'key-')}%SHELLBAY_SESSION%.txt"\r\n` + fs.readFileSync(cmd, 'utf8'))
  let app = await launch(home), p = await app.page()
  await until('the window', async () => /Start a session/.test(await p.text()))
  const keyOf = (id) => { try { return fs.readFileSync(path.join(home, `key-${id}.txt`), 'utf8').trim() || undefined } catch { return undefined } }
  return {
    home, keyOf, get app() { return app }, get p() { return p },
    async chat() { const s = await p.eval(`return await bay.ask('create',{command:${q(e.claude)},cwd:${q(home)}})`); await until('its key', () => keyOf(s.id), 40_000); return s.id },
    state: () => p.eval('return await bay.browserState()'),
    saved: (id) => { const all = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')); return (all.sessions ?? all).find((x) => x.id === id) },
    /** Closes the window process and starts it again, with the same home. */
    async restart() { app.killTree(); app = await launch(home); p = await app.page(); await until('the window again', async () => (await p.text()).length > 0, 30_000) },
    async end() { app.killTree(); await endKeeper(home).catch(() => {}) },
  }
}
function tools(t, id) {
  // a pretend Claude Code for publishing, so no test ever publishes to a real account
  const publisher = path.join(t.home, 'pretend-publisher.cmd')
  fs.writeFileSync(publisher, '@echo https://claude.ai/artifact/PRETEND1> "%SHELLBAY_PUBLISH_LINK%"\r\n')
  const p = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: t.home, SHELLBAY_SESSION: id, SHELLBAY_BROWSER_KEY: t.keyOf(id), SHELLBAY_PUBLISHER: publisher }, stdio: ['pipe', 'pipe', 'inherit'] }), got = new Map()
  readline.createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
  let n = 0
  const call = (name, args = {}, ms = 40_000) => { const id = ++n; p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); return until(`${name} to answer`, () => got.get(id), ms).then((m) => m.result) }
  return { call, end: () => p.kill() }
}
const q = JSON.stringify
const said = (r) => r.content[0].text
const pick = (t, id) => until('the chat picked', () => t.p.eval(`const r = document.querySelector('[data-session="${id}"]'); r?.click(); return r?.getAttribute('aria-current') === 'true'`))
const tab = (p, name) => p.eval(`const b = [...document.querySelectorAll('.files .tab-row button')].find((b) => b.textContent === ${q(name)}); if (!b) return false; b.click(); return true`)
/** Answers the card in the chat, which can come a moment after its words show in the list. */
const answer = (t, name) => until(`${name} in the card`, () => t.p.eval(`const b = [...document.querySelectorAll('.browser-ask button')].find((b) => b.textContent === ${q(name)}); b?.click(); return !!b`))
const pressed = (p) => p.eval(`return document.querySelector('.files .tab-row button[aria-pressed=true]')?.textContent ?? ''`)

test('An agent opens a page in the built-in browser, reads it, and its click waits for Allow', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    await pick(t, id)
    const opened = await a.call('browser_open', { url: `${site}/link-out` })
    assert.equal(opened.isError, false, said(opened))
    assert.match(said(opened), /Opened "Links"/)
    const read = await a.call('browser_read')
    assert.match(said(read), /\[1\] link "Next"/)
    assert.match(said(read), /Somewhere else/)
    const clicked = a.call('browser_click', { number: 1 })
    const host = new URL(site).host
    await until('the card', async () => (await t.p.text()).includes(`Click link "Next" on ${host}?`), 15_000)
    await answer(t, 'Allow')
    const r = await clicked
    assert.equal(r.isError, false, said(r))
    await until('the next page showing', async () => { const s = await t.state(); return s.tabs.find((x) => x.id === s.showing)?.url.endsWith('/next') })
    a.end()
  } finally { await t.end() }
})

test('Typing into a password field always asks, and read never gives its value', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    await pick(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/form` })).isError, false)
    const read = said(await a.call('browser_read'))
    assert.doesNotMatch(read, /hunter2/)
    assert.match(read, /\[2\] password field/)
    const typed = a.call('browser_type', { number: 2, text: 'secret' })
    await until('the card', async () => (await t.p.text()).includes('Type into a password field on'), 15_000)
    await answer(t, "Don't allow")
    assert.match(said(await typed), /didn't allow/)
    a.end()
  } finally { await t.end() }
})

test('A chat Matt is not looking at works in its own tab without taking the view away', async () => {
  const t = await start()
  try {
    const mine = await t.chat(), other = await t.chat()
    await pick(t, mine)
    const m = tools(t, mine)
    assert.equal((await m.call('browser_open', { url: `${site}/` })).isError, false)
    await until('its page tab picked', async () => (await pressed(t.p)) === 'Home')
    const before = (await t.state()).showing
    const o = tools(t, other)
    const r = await o.call('browser_open', { url: `${site}/other` })
    assert.equal(r.isError, false, said(r))
    const s = await t.state()
    assert.equal(s.showing, before, 'still the tab Matt was looking at')
    assert.equal(s.tabs.length, 2)
    assert.equal(await pressed(t.p), 'Home')
    assert.equal(await t.p.eval(`return document.querySelector('[data-session="${mine}"]').getAttribute('aria-current')`), 'true')
    m.end(); o.end()
  } finally { await t.end() }
})

test('A tab not showing can still be read and screenshotted', async () => {
  const t = await start()
  try {
    const first = await t.chat(), second = await t.chat()
    await pick(t, first)
    const f = tools(t, first), s = tools(t, second)
    assert.equal((await f.call('browser_open', { url: `${site}/` })).isError, false)
    assert.equal((await s.call('browser_open', { url: `${site}/other` })).isError, false)
    const st = await t.state()
    assert.notEqual(st.tabs.find((x) => x.url.endsWith('/other')).id, st.showing, 'the second tab is not showing')
    assert.match(said(await s.call('browser_read')), /Another page/)
    const started = Date.now(), shot = await s.call('browser_screenshot', {}, 15_000)
    assert.equal(shot.isError, false, JSON.stringify(shot).slice(0, 300))
    assert.equal(shot.content[0].type, 'image')
    assert.ok(shot.content[0].data.length > 2000, `a real picture, ${shot.content[0].data.length} characters`)
    assert.ok(Date.now() - started < 10_000, 'within 10 seconds')
    f.end(); s.end()
  } finally { await t.end() }
})

test('Closing a tab while an agent uses it answers the agent', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    const started = Date.now(), opening = a.call('browser_open', { url: `${site}/slow` })
    const tabId = await until('its tab', async () => (await t.state()).tabs.find((x) => x.url.endsWith('/slow'))?.id)
    await t.p.eval(`bay.browserAct('close', ${q(String(tabId))})`)
    const r = await opening
    assert.equal(r.isError, true)
    assert.match(said(r), /closed/)
    assert.ok(Date.now() - started < 35_000)
    // the keeper isn't stuck: the chat can go on
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    a.end()
  } finally { await t.end() }
})

test('A page that never finishes loading still opens', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    const started = Date.now(), r = await a.call('browser_open', { url: `${site}/slow` })
    assert.equal(r.isError, false, said(r))
    assert.ok(Date.now() - started < 20_000, `answered in ${Date.now() - started} ms`)
    assert.match(said(await a.call('browser_read')), /Still coming/)
    a.end()
  } finally { await t.end() }
})

test('Two chats use the browser at once, each in its own tab', async () => {
  const t = await start()
  try {
    const one = await t.chat(), two = await t.chat()
    const a = tools(t, one), b = tools(t, two)
    await Promise.all([a.call('browser_open', { url: `${site}/link-out` }), b.call('browser_open', { url: `${site}/other` })])
    const [ra, rb] = await Promise.all([a.call('browser_read'), b.call('browser_read')])
    assert.match(said(ra), /Somewhere else/)
    assert.match(said(rb), /Another page/)
    const ca = a.call('browser_click', { number: 1 }), cb = b.call('browser_click', { number: 1 })
    await until('both cards', () => t.saved(one)?.browserAsk && t.saved(two)?.browserAsk, 15_000)
    assert.match(t.saved(one).browserAsk.text, /link "Next"/)
    assert.match(t.saved(two).browserAsk.text, /link "Onward"/)
    for (const id of [one, two]) await t.p.eval(`return await bay.ask('browser-allow',{ask:${q(t.saved(id).browserAsk.id)},allow:false})`)
    assert.match(said(await ca), /didn't allow/)
    assert.match(said(await cb), /didn't allow/)
    a.end(); b.end()
  } finally { await t.end() }
})

test('Stop the agent here stops that chat using the tab', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    const s = await t.state()
    assert.ok(s.tabs[0].agent, 'the tab says an agent uses it')
    await t.p.eval(`bay.browserAct('stop-agent', ${q(String(s.tabs[0].id))})`)
    const r = await until('refused', async () => { const x = await a.call('browser_read'); return x.isError && x })
    assert.equal(said(r), 'The person stopped you using this tab.')
    a.end()
  } finally { await t.end() }
})

test('Logins stay after shellBay restarts', async () => {
  const t = await start()
  try {
    await t.p.eval(`bay.browserAct('new', ${q(`${site}/cookie-set`)})`)
    const tabId = await until('signed in', async () => (await t.state()).tabs.find((x) => x.url.endsWith('/cookie-set') && !x.loading)?.id)
    // a closed tab lets the browser write what it holds
    await t.p.eval(`bay.browserAct('close', ${q(String(tabId))})`)
    await until('the tab gone', async () => (await t.state()).tabs.length === 0)
    await sleep(3000)
    await t.restart()
    const id = await t.chat(), a = tools(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/cookie-read` })).isError, false)
    assert.match(said(await a.call('browser_read')), /cookie:signed=yes/)
    a.end()
  } finally { await t.end() }
})

test('An agent shows a page it made in its artifacts folder, and publishes it when asked', async () => {
  const t = await start()
  try {
    const id = await t.chat()
    await pick(t, id)
    fs.mkdirSync(path.join(t.home, 'artifacts'), { recursive: true })
    fs.writeFileSync(path.join(t.home, 'artifacts', 'report.html'), '<title>Weekly report</title><h1>Weekly report</h1>')
    const a = tools(t, id)
    const shown = await a.call('show_artifact', { path: 'artifacts/report.html' })
    assert.equal(shown.isError, false, said(shown))
    assert.match(said(shown), /Weekly report/)
    await until('its page tab picked and showing', async () => (await pressed(t.p)) === 'Weekly report' && (await t.state()).shown)
    const outside = path.join(os.tmpdir(), `shellbay-outside-${process.pid}.html`)
    fs.writeFileSync(outside, '<title>Private</title>')
    const refused = await a.call('show_artifact', { path: outside })
    assert.equal(refused.isError, true)
    assert.match(said(refused), /outside this chat's folder/)
    fs.rmSync(outside, { force: true })
    const published = await a.call('publish_artifact', { path: 'artifacts/report.html', title: 'Weekly report' }, 60_000)
    assert.equal(said(published), 'Published: https://claude.ai/artifact/PRETEND1')
    a.end()
  } finally { await t.end() }
})

test('With shellBay\'s window closed, browser tools say so', async () => {
  const t = await start()
  try {
    const id = await t.chat()
    t.app.killTree()
    const a = tools(t, id)
    const r = await until('the keeper notices', async () => { const x = await a.call('browser_open', { url: `${site}/` }); return x.isError && x }, 20_000)
    assert.equal(said(r), "shellBay's window is closed, so the browser isn't there. Ask the person to open shellBay.")
    a.end()
  } finally { await t.end() }
})

const pageTabs = (t) => t.p.eval(`return [...document.querySelectorAll('.files .browser-tab .name')].map((b) => b.textContent)`)

test('A page an agent opens shows by itself, each time, and when Matt comes to its chat', async () => {
  const t = await start()
  try {
    const one = await t.chat(), two = await t.chat()
    const a = tools(t, one), b = tools(t, two)
    await pick(t, one)
    await tab(t.p, 'Files')
    // another chat asks first, in a turn that goes on
    assert.equal((await b.call('browser_open', { url: `${site}/other` })).isError, false)
    assert.equal(await pressed(t.p), 'Files', "another chat's page doesn't open the panel's browser")
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    await until('the first page by itself', async () => (await pressed(t.p)) === 'Home' && (await t.state()).shown)
    // back to Files, and a second page in the same turn
    await tab(t.p, 'Files')
    await until('the page out of sight', async () => !(await t.state()).shown)
    assert.equal((await a.call('browser_open', { url: `${site}/next` })).isError, false)
    await until('the second page by itself', async () => (await pressed(t.p)) === 'Next' && (await t.state()).shown)
    await tab(t.p, 'Files')
    await pick(t, two)
    await until("the other chat's page, on coming to it", async () => (await pressed(t.p)) === 'Other' && (await t.state()).shown)
    // it opened once: Files stays Files after that
    await tab(t.p, 'Files')
    await pick(t, one); await pick(t, two)
    await sleep(500)
    assert.equal(await pressed(t.p), 'Files')
    a.end(); b.end()
  } finally { await t.end() }
})

test('Each chat shows its own pages only, and has its own one in front', async () => {
  const t = await start()
  try {
    const one = await t.chat(), two = await t.chat(), three = await t.chat()
    const a = tools(t, one), b = tools(t, two)
    await pick(t, one)
    await a.call('browser_open', { url: `${site}/` })
    await a.call('browser_open', { url: `${site}/next` })
    await b.call('browser_open', { url: `${site}/other` })
    await until('its two pages', async () => (await pageTabs(t)).join() === 'Home,Next')
    assert.ok(await tab(t.p, 'Home'))
    await until('Home in front', async () => (await pressed(t.p)) === 'Home')
    await pick(t, two)
    await until("the second chat's page alone", async () => (await pageTabs(t)).join() === 'Other' && (await showingUrl(t)).endsWith('/other'))
    // a chat with no pages has none, and nothing of another's shows
    await pick(t, three)
    await until('no pages', async () => { const s = await t.state(); return !(await pageTabs(t)).length && s.showing === null })
    // Matt's own new tab belongs to the chat he is in
    assert.ok(await click(t, 'New tab'))
    await until('his tab', async () => (await pageTabs(t)).join() === 'New tab')
    await pick(t, one)
    await until('Home still in front', async () => (await pageTabs(t)).join() === 'Home,Next' && (await showingUrl(t)).endsWith(':' + new URL(site).port + '/'))
    // closing the one in front brings the chat's other page, not another chat's
    assert.ok(await click(t, 'Close Home'))
    await until('Next in front', async () => (await pageTabs(t)).join() === 'Next' && (await showingUrl(t)).endsWith('/next'))
    a.end(); b.end()
  } finally { await t.end() }
})

test('A long page name is cut inside its tab', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    await pick(t, id)
    for (let n = 0; n < 3; n++) assert.equal((await a.call('browser_open', { url: `${site}/long` })).isError, false)
    await until('three tabs', async () => (await pageTabs(t)).length === 3)
    const tabs = await t.p.eval(`return [...document.querySelectorAll('.files .browser-tab')].map((el) => { const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right] }; return { tab: box(el), name: box(el.querySelector('.name span')), close: box(el.querySelector('.close')) } })`)
    for (const [i, x] of tabs.entries()) {
      assert.ok(x.tab[1] - x.tab[0] <= 181, `as wide as a tab: ${JSON.stringify(x)}`)
      assert.ok(x.name[1] <= x.close[0] + 1 && x.close[1] <= x.tab[1] + 1, `its name and close button inside it: ${JSON.stringify(x)}`)
      if (i) assert.ok(tabs[i - 1].tab[1] <= x.tab[0] + 1, 'tabs do not overlap')
    }
    assert.ok(tabs[0].name[1] - tabs[0].name[0] > 100, `enough of the name to read: ${JSON.stringify(tabs[0])}`)
    await until('the whole picked tab in sight', () => t.p.eval(`const r = document.querySelector('.files .views').getBoundingClientRect(), c = document.querySelector('.files .browser-tab[data-on] .close').getBoundingClientRect(); return c.right <= r.right + 1`))
    if (process.env.SHOT) await t.p.shot(process.env.SHOT)
    a.end()
  } finally { await t.end() }
})

/** A chat picked, with its Browser tab showing. */
async function panel(t) {
  const id = await t.chat()
  await pick(t, id)
  // web pages are tabs in the panel's own row, after Files and the rest, with New tab at the end
  await until('New tab in the row', () => t.p.eval(`const b = document.querySelector('.files .tab-row [aria-label="New tab"]'); b?.click(); return !!b`))
  await until('the toolbar', () => t.p.eval(`return !!document.querySelector('.browser-address')`))
  await until('the new tab showing', async () => { const s = await t.state(); return s.tabs.length === 1 && s.showing === s.tabs[0].id })
  return id
}
const click = (t, name) => t.p.eval(`const b = [...document.querySelectorAll('.files button, .browser button')].find((b) => b.textContent === ${q(name)} || b.getAttribute('aria-label') === ${q(name)}); b?.click(); return !!b`)
async function goTo(t, text) {
  await t.p.eval(`const i = document.querySelector('.browser-address'); i.focus(); i.select()`)
  await t.p.type(text)
  await t.p.key('Enter')
}
const showingUrl = async (t) => { const s = await t.state(); return s.tabs.find((x) => x.id === s.showing)?.url ?? '' }

test('The toolbar shows the tabs, and New tab, a tab\'s close button and the address bar work', async () => {
  const t = await start()
  try {
    await panel(t)
    await until('a tab', async () => (await t.state()).tabs.length === 1)
    assert.equal(await pressed(t.p), 'New tab')
    assert.ok(!(await t.p.eval(`return [...document.querySelectorAll('.files .tab-row button')].some((b) => b.textContent === 'Browser')`)), 'no Browser tab holding tabs of its own')
    assert.ok(await t.p.eval(`return [...document.querySelectorAll('.files .tab-row button')].some((b) => b.textContent === 'Files')`))
    await goTo(t, `${site}/`)
    await until('its title in the tab row', async () => (await pressed(t.p)) === 'Home')
    // Files shows the files, and picking the page tab again shows the page
    assert.ok(await tab(t.p, 'Files'))
    await until('the page out of sight', async () => !(await t.state()).shown)
    assert.ok(await tab(t.p, 'Home'))
    await until('the page again', async () => (await t.state()).shown)
    await goTo(t, 'two words')
    await until('a search', async () => (await showingUrl(t)).startsWith(`${site}/search?q=two+words`))
    const id = (await t.state()).showing
    assert.ok(await click(t, `Close ${(await t.state()).tabs[0].title}`))
    await until('the tab gone', async () => !(await t.state()).tabs.some((x) => x.id === id))
  } finally { await t.end() }
})

test('Back, forward and reload', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/link-out`)
    await until('the first page loaded', async () => { const s = await t.state(), x = s.tabs.find((x) => x.id === s.showing); return x?.url.endsWith('/link-out') && !x.loading })
    await goTo(t, `${site}/next`)
    await until('the second page loaded', async () => { const s = await t.state(), x = s.tabs.find((x) => x.id === s.showing); return x?.url.endsWith('/next') && !x.loading })
    assert.ok(await click(t, 'Back'))
    await until('back', async () => (await showingUrl(t)).endsWith('/link-out'))
    assert.ok(await click(t, 'Forward'))
    await until('forward', async () => (await showingUrl(t)).endsWith('/next'))
    const was = hits['/next']
    assert.ok(await click(t, 'Reload'))
    await until('reloaded', () => hits['/next'] > was)
  } finally { await t.end() }
})

test('While an agent uses a tab, the toolbar says which chat, with Stop the agent here', async () => {
  const t = await start()
  try {
    const id = await panel(t), a = tools(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    await until('the agent line', async () => /is using this tab/.test(await t.p.eval(`return document.querySelector('.browser-agent')?.textContent ?? ''`)))
    assert.ok(await click(t, 'Stop the agent here'))
    const r = await until('refused', async () => { const x = await a.call('browser_read'); return x.isError && x })
    assert.equal(said(r), 'The person stopped you using this tab.')
    a.end()
  } finally { await t.end() }
})

test('A download shows its name with Show in folder', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page', async () => (await showingUrl(t)).endsWith('/'))
    await goTo(t, `${site}/file.txt`)
    await until('the download line', async () => /file\.txt/.test(await t.p.eval(`return document.querySelector('.browser-download')?.textContent ?? ''`)), 20_000)
    assert.ok(await t.p.eval(`return [...document.querySelectorAll('.browser-download button')].some((b) => b.textContent === 'Show in folder')`))
    await until('the file', () => fs.existsSync(path.join(t.home, 'downloads', 'file.txt')))
  } finally { await t.end() }
})

test('A menu over the panel shows a still picture of the page in its place', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown && (await showingUrl(t)).endsWith('/'))
    await t.p.eval(`document.body.dataset.over = '1'`)
    await until('a still picture instead', async () => !(await t.state()).shown && await t.p.eval(`return !!document.querySelector('.browser-view img')`))
    await t.p.eval(`delete document.body.dataset.over`)
    await until('the page again', async () => (await t.state()).shown && !(await t.p.eval(`return !!document.querySelector('.browser-view img')`)))
  } finally { await t.end() }
})

/** The label of the shellBay window a page is in. */
const labelOf = async (p) => { await until('its page', () => p.eval(`return typeof bay !== 'undefined'`).catch(() => false)); return p.eval('return (await bay.info()).label') }

test('The tabs follow whichever shellBay window shows the Browser tab', async () => {
  const t = await start()
  try {
    const id = await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown)
    const main = await labelOf(t.p)
    assert.equal((await t.state()).window, main, 'held by the main window')
    // the chat moves to a separate window, whose side panel shows the Browser tab
    await t.p.eval(`localStorage.setItem('files alone', '1'); bay.popOut(${q(id)})`)
    const p2 = await t.app.page((x) => x.url.includes('#session='))
    await until('its page tab', () => tab(p2, 'Home'))
    // the quiet window opens narrower than the 900 pixels its side panel needs; as if it were wider, the panel shows
    await p2.eval(`document.head.insertAdjacentHTML('beforeend', '<style>@media (max-width: 900px) { .files { display: block !important } }</style>')`)
    const other = await labelOf(p2)
    await until('the tabs moved there', async () => (await t.state()).window === other)
    assert.equal((await t.state()).tabs.length, 1)
    p2.close()
  } finally { await t.end() }
})

test('Pop out gives the browser its own window, and Back in the panel puts it back', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown)
    const main = await labelOf(t.p)
    assert.ok(await click(t, 'Pop out'))
    const p2 = await t.app.page((x) => x.url.endsWith('#browser'))
    const own = await labelOf(p2)
    await until('in its own window', async () => { const s = await t.state(); return s.popped && s.window === own && s.shown })
    await until('the panel says where it is', async () => /in its own window/.test(await t.p.eval(`return document.querySelector('.browser')?.textContent ?? ''`)))
    assert.ok(await click(t, 'Back in the panel'))
    await until('back in the panel', async () => { const s = await t.state(); return !s.popped && s.window === main && s.tabs.length === 1 })
    await until('its window gone', async () => !(await t.app.pages()).some((x) => x.url.endsWith('#browser')))
  } finally { await t.end() }
})

test('Closing the popped-out window puts the browser back in the panel', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown)
    const main = await labelOf(t.p)
    assert.ok(await click(t, 'Pop out'))
    const p2 = await t.app.page((x) => x.url.endsWith('#browser'))
    await labelOf(p2)
    await until('popped', async () => (await t.state()).popped)
    await p2.eval(`bay.window('close')`)
    await until('back in the panel, its tab still open', async () => { const s = await t.state(); return !s.popped && s.window === main && s.tabs.length === 1 })
    await until('shown in the panel again', async () => (await t.state()).shown)
  } finally { await t.end() }
})
