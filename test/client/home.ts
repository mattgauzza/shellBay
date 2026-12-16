import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Where everything shellBay writes lives. Tests and development copies must set SHELLBAY_HOME. */
export function home(): string {
  return path.resolve(process.env.SHELLBAY_HOME || path.join(process.env.LOCALAPPDATA || os.homedir(), 'shellBay'))
}

/** Each of shellBay's processes that answers has a pipe of its own. The keeper's has no name. */
export function pipeName(home: string, name = ''): string {
  const key = `${os.userInfo().username}\n${path.resolve(home).toLowerCase()}${name && `\n${name}`}`
  return `\\\\.\\pipe\\shellbay-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}`
}

/** The key the app and keeper prove they share. Made on first use, readable only by this user. */
export function secret(home: string): Buffer {
  const file = path.join(home, 'secret')
  const read = () => {
    try {
      const b = fs.readFileSync(file)
      return b.length === 32 ? b : null
    } catch {
      return null
    }
  }
  const existing = read()
  if (existing) return existing
  fs.mkdirSync(home, { recursive: true })
  const mine = `${file}.${process.pid}`
  fs.writeFileSync(mine, crypto.randomBytes(32), { mode: 0o600 })
  if (process.platform === 'win32') {
    const { username } = os.userInfo()
    const who = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${username}` : username
    execFileSync('icacls', [mine, '/inheritance:r', '/grant:r', `${who}:F`], { windowsHide: true, stdio: 'ignore' })
  }
  try {
    // link fails if another process got there first, so both end up with the same key
    if (fs.existsSync(file)) fs.rmSync(file)
    fs.linkSync(mine, file)
  } catch {
    /* the other process's key is used */
  }
  fs.rmSync(mine, { force: true })
  const made = read()
  if (!made) throw new Error(`Could not create ${file}`)
  return made
}
