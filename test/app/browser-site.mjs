// What the tests of the built-in browser share: a site with pages, shellBay with pretend agents, and their tools.
import { before, after } from 'node:test'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { EXE, endKeeper, engines, launch, newHome, sleep, until } from './drive.mjs'

// ---- the pages
export let server, site = ''
export const hits = {}
export const PAGES = {
  '/': '<title>Home</title><p>Welcome home</p>',
  '/link-out': '<title>Links</title><p>Somewhere else</p><a href="/next">Next</a>',
  '/next': '<title>Next</title><p>The next page</p>',
  '/form': '<title>Sign in</title><input name="user" placeholder="Name" value="matt"><input type="password" name="pass" value="hunter2"><button>Sign in</button>',
  '/long': '<title>A very long page title that could never fit in one tab of the side panel</title><p>Long</p>',
  '/size': '<p>Size</p><script>const say = () => { document.title = [innerWidth, innerHeight].map((n) => Math.round(n * devicePixelRatio)).join(" ") }; say(); addEventListener("resize", say)</script>',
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
export async function start() {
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
    async restart() {
      app.killTree()
      // started again at once after such a sudden end, the web view can fail to open its storage, and then it begins with an empty one
      await sleep(3000)
      app = await launch(home); p = await app.page(); await until('the window again', async () => (await p.text()).length > 0, 30_000) },
    async end() { app.killTree(); await endKeeper(home).catch(() => {}) },
  }
}
export function tools(t, id) {
  // a pretend Claude Code for publishing, so no test ever publishes to a real account
  const publisher = path.join(t.home, 'pretend-publisher.cmd')
  fs.writeFileSync(publisher, '@echo https://claude.ai/artifact/PRETEND1> "%SHELLBAY_PUBLISH_LINK%"\r\n')
  const p = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: t.home, SHELLBAY_SESSION: id, SHELLBAY_BROWSER_KEY: t.keyOf(id), SHELLBAY_PUBLISHER: publisher }, stdio: ['pipe', 'pipe', 'inherit'] }), got = new Map()
  readline.createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
  let n = 0
  const call = (name, args = {}, ms = 40_000) => { const id = ++n; p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); return until(`${name} to answer`, () => got.get(id), ms).then((m) => m.result) }
  return { call, end: () => p.kill() }
}
export const q = JSON.stringify
export const said = (r) => r.content[0].text
export const pick = (t, id) => until('the chat picked', () => t.p.eval(`const r = document.querySelector('[data-session="${id}"]'); r?.click(); return r?.getAttribute('aria-current') === 'true'`))
export const tab = (p, name) => p.eval(`const b = [...document.querySelectorAll('.files .tab-row button')].find((b) => b.textContent === ${q(name)}); if (!b) return false; b.click(); return true`)
/** Answers the card in the chat, which can come a moment after its words show in the list. */
export const answer = (t, name) => until(`${name} in the card`, () => t.p.eval(`const b = [...document.querySelectorAll('.browser-ask button')].find((b) => b.textContent === ${q(name)}); b?.click(); return !!b`))
export const pressed = (p) => p.eval(`return document.querySelector('.files .tab-row button[aria-pressed=true]')?.textContent ?? ''`)
export const pageTabs = (t) => t.p.eval(`return [...document.querySelectorAll('.files .browser-tab .name')].map((b) => b.textContent)`)
/** A chat picked, with its Browser tab showing. */
export async function panel(t) {
  const id = await t.chat()
  await pick(t, id)
  // web pages are tabs in the panel's own row, after Files and the rest, with New tab at the end
  await until('New tab in the row', () => t.p.eval(`const b = document.querySelector('.files .tab-row [aria-label="New tab"]'); b?.click(); return !!b`))
  await until('the toolbar', () => t.p.eval(`return !!document.querySelector('.browser-address')`))
  await until('the new tab showing', async () => { const s = await t.state(); return s.tabs.length === 1 && s.showing === s.tabs[0].id })
  return id
}
export const click = (t, name) => t.p.eval(`const b = [...document.querySelectorAll('.files button, .browser button')].find((b) => b.textContent === ${q(name)} || b.getAttribute('aria-label') === ${q(name)}); b?.click(); return !!b`)
export async function goTo(t, text) {
  await t.p.eval(`const i = document.querySelector('.browser-address'); i.focus(); i.select()`)
  await t.p.type(text)
  await t.p.key('Enter')
}
export const showingUrl = async (t) => { const s = await t.state(); return s.tabs.find((x) => x.id === s.showing)?.url ?? '' }
/** The label of the shellBay window a page is in. */
export const labelOf = async (p) => { await until('its page', () => p.eval(`return typeof bay !== 'undefined'`).catch(() => false)); return p.eval('return (await bay.info()).label') }
