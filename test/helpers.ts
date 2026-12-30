import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after } from 'node:test'
import os from 'node:os'
import path from 'node:path'
import { ensureKeeper } from './client/ensure.ts'
import type { Session } from '../shared/types.ts'

// Ending a PowerShell from the Microsoft Store while it starts can end every other one on this PC, so tests run a copy.
process.env.SHELLBAY_POWERSHELL ??= path.join(os.tmpdir(), 'shellbay-powershell')
// chats run in their terminal in these tests, unless a test asks for engines
process.env.SHELLBAY_ENGINE ??= '0'
// No test may read this computer's real chats. Tests of the history turn it on for their own folders.
process.env.SHELLBAY_HISTORY ??= '0'

// Each test file's homes go when the file ends, after its own clean-up has ended the app and its keeper.
const homes: string[] = []
// A folder a program still runs in cannot go, and deleting it then leaves what is in it, so files go first, at every depth: a pretend
// server ends when its log does. A keeper that is still ending can write its sessions once more, so a home is gone when it stays gone.
const empty = (h: string): void => { try { for (const f of fs.readdirSync(h, { withFileTypes: true })) { const at = path.join(h, f.name); if (f.isDirectory()) empty(at); else try { fs.rmSync(at, { force: true }) } catch {} } } catch {} try { fs.rmdirSync(h) } catch {} }
after(async () => {
  for (const end = Date.now() + 15_000; homes.some((h) => fs.existsSync(h)) && Date.now() < end; await new Promise((r) => setTimeout(r, 500))) homes.forEach(empty)
})
export const newHome = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), 'shellbay-test-')); homes.push(h); return h }
export const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export async function until<T>(what: string, ok: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const v = await ok(); if (v) return v as NonNullable<T> }
  assert.fail(`timed out waiting for ${what}`)
}

/** A stand-in for the app: connects to a real keeper and follows what it says. */
export async function client(home: string, watch: (m: any) => void = () => {}): ReturnType<typeof joined> {
  // a keeper that is ending can still take a connection, and then closes it, before or after they know each other. The app connects again too.
  for (let tries = 0; ; tries++) { try { return await joined(home, watch) } catch (e) { if ((e !== CLOSED && (e as Error).message !== 'The keeper closed the connection') || tries === 5) throw e } }
}
const CLOSED = new Error('the keeper closed the connection before it sent its list')
async function joined(home: string, watch: (m: any) => void) {
  const peer = await ensureKeeper(home), sessions = new Map<string, Session>(), text = new Map<string, string>()
  const waiting = new Map<number, { done(v: any): void; fail(e: Error): void }>()
  let n = 0, listed = false, closed = false
  peer.onClose(() => { closed = true })
  peer.onMessage((m) => {
    watch(m)
    if (m.re) { const w = waiting.get(m.re); waiting.delete(m.re); if (m.error) w?.fail(Object.assign(new Error(m.error), { code: m.code })); else w?.done(m.result) }
    if (m.t === 'sessions') { listed = true; sessions.clear(); for (const s of m.sessions) sessions.set(s.id, s) }
    if (m.t === 'session') sessions.set(m.session.id, m.session)
    if (m.t === 'gone') sessions.delete(m.id)
    if (m.t === 'snapshot') text.set(m.id, m.data)
    if (m.t === 'data') text.set(m.id, (text.get(m.id) ?? '') + m.data)
  })
  await until('the session list', () => listed || closed)
  if (!listed) throw CLOSED
  const ask = (t: string, o: object = {}) => new Promise<any>((done, fail) => { waiting.set(++n, { done, fail }); peer.send({ t, re: n, ...o }) })
  return {
    peer, sessions, text, ask,
    async start(command: string, cwd = os.tmpdir()) { const s: Session = await ask('create', { command, cwd }); await ask('attach', { id: s.id, cols: 100, rows: 30 }); return s.id },
    has: (id: string, t: string | RegExp) => (typeof t === 'string' ? (text.get(id) ?? '').includes(t) : t.test(text.get(id) ?? '')),
    quit: async () => { peer.send({ t: 'quit' }); await new Promise<void>((r) => peer.onClose(r)) }
  }
}
