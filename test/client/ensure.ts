import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { connect, type Peer, type WireError } from './wire.ts'

export const EXE = process.env.SHELLBAY_EXE ?? fileURLToPath(new URL('../../app/target/debug/shellbay.exe', import.meta.url))

/** Connects to this home's keeper, starting one if there is none. */
export async function ensureKeeper(home: string): Promise<Peer> {
  let started = 0
  for (const end = Date.now() + 10_000; ; await new Promise((r) => setTimeout(r, 60))) {
    try { return await connect(home) } catch (e) { if ((e as WireError).code !== 'absent' || Date.now() > end) throw e }
    if (Date.now() - started < 4000) continue
    started = Date.now()
    fs.mkdirSync(home, { recursive: true })
    spawn(EXE, ['--start-keeper'], { cwd: home, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_ENGINE: process.env.SHELLBAY_ENGINE ?? '0' } }).on('error', () => {}).unref()
  }
}
