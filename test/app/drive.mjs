// Drives the built app through its debugging port, with real key presses.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Ending a PowerShell from the Microsoft Store while it starts can end every other one on this PC, so tests run a copy.
process.env.SHELLBAY_POWERSHELL ??= path.join(os.tmpdir(), 'shellbay-powershell')
const root = fileURLToPath(new URL('../../', import.meta.url))
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const newHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'shellbay-test-'))
export const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
export async function until(what, ok, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await ok(); if (v) return v }
  throw new Error(`timed out waiting for ${what}`)
}
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })

async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map()
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let n = 0
  ws.onmessage = (e) => { const m = JSON.parse(e.data); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); m.error ? w.j(new Error(m.error.message)) : w.r(m.result) } }
  // a page that closes itself never answers the request that closed it
  ws.onclose = () => { for (const w of waiting.values()) w.r({ result: {} }); waiting.clear() }
  const send = (method, params = {}) => new Promise((r, j) => { waiting.set(++n, { r, j }); ws.send(JSON.stringify({ id: n, method, params })) })
  const CODES = { Enter: 13, Tab: 9, Escape: 27, Delete: 46, ArrowUp: 38, ArrowDown: 40, End: 35, Home: 36, F2: 113 }
  return {
    send,
    async eval(js) { const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value },
    text() { return this.eval('return document.body?.innerText ?? ""') },
    async key(combo) {
      const parts = combo.split('+'), key = parts.pop(), modifiers = (parts.includes('Alt') ? 1 : 0) | (parts.includes('Ctrl') ? 2 : 0) | (parts.includes('Shift') ? 8 : 0)
      const windowsVirtualKeyCode = CODES[key] ?? (/^[a-z0-9 ]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0), plain = key.length === 1 && !(modifiers & 3)
      await send('Input.dispatchKeyEvent', { type: plain || key === 'Enter' ? 'keyDown' : 'rawKeyDown', key, modifiers, windowsVirtualKeyCode, ...(plain ? { text: key } : key === 'Enter' ? { text: '\r' } : {}) })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers, windowsVirtualKeyCode })
    },
    async type(s) { for (const c of s) await this.key(c) },
    async shot(file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot')).data, 'base64')) },
    close() { ws.close() }
  }
}

export const EXE = process.env.SHELLBAY_EXE ?? path.join(root, 'app/target/debug/shellbay.exe')
export async function launch(home, exe = EXE) {
  const port = await freePort(), env = { ...process.env, SHELLBAY_HOME: home, SHELLBAY_QUIET: '1', SHELLBAY_SHELLS: process.env.SHELLBAY_SHELLS ?? '0', SHELLBAY_HISTORY: process.env.SHELLBAY_HISTORY ?? '0', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding ${process.env.BROWSER_ARGS ?? ''}` }
  const log = fs.openSync(path.join(home, 'app-test.log'), 'a')
  const p = spawn(exe, [], { env, stdio: ['ignore', log, log] })
  const pages = async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => [])).filter((t) => t.type === 'page')
  const page = async (match = (t) => !t.url.includes('#')) => attach(await until('a window', async () => (await pages()).find(match)))
  return { pid: p.pid, pages, page, killTree: () => { try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* it already ended */ } } }
}

/** Ends this test's keeper, and with it every session. */
export async function endKeeper(home) {
  const { connect } = await import('../client/wire.ts')
  process.env.SHELLBAY_HOME = home
  const peer = await connect(home).catch(() => null)
  if (peer) { peer.send({ t: 'quit' }); await new Promise((r) => peer.onClose(r)) }
}
