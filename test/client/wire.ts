import crypto from 'node:crypto'
import net from 'node:net'
import { pipeName, secret } from './home.ts'

export const PROTOCOL = 1
const HELLO_MS = 2000
const HELLO_MAX = 4096
const MESSAGE_MAX = 64 * 1024 * 1024

export type Peer = {
  send(m: object): void
  onMessage(f: (m: any) => void): void
  onClose(f: () => void): void
  close(): void
  /** Bytes given to send() that the other side has not taken yet. */
  readonly backlog: number
}
export type Server = { close(): Promise<void> }
export type WireError = Error & { code: 'auth' | 'version' | 'absent' }

const fail = (code: WireError['code'], text: string) => Object.assign(new Error(text), { code }) as WireError
const HEX = /^[0-9a-f]{64}$/

/** Proves the key is known without sending it. The role stops one side's proof being replayed as the other's. */
const prove = (key: Buffer, role: 'app' | 'keeper', keeperAsks: string, appAsks: string) =>
  crypto.createHmac('sha256', key).update(`shellbay ${role} ${keeperAsks} ${appAsks}`).digest('hex')
const matches = (a: unknown, b: string) => typeof a === 'string' && HEX.test(a) && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** Calls `line` for each complete line. `limit` guards against a sender that never ends one. */
function reader(socket: net.Socket, line: (text: string) => void) {
  const state = { limit: HELLO_MAX }
  let parts: Buffer[] = [], size = 0
  socket.on('data', (d: Buffer) => {
    for (let from = 0; from < d.length && !socket.destroyed; ) {
      const nl = d.indexOf(10, from)
      const piece = d.subarray(from, nl < 0 ? d.length : nl)
      parts.push(piece)
      size += piece.length
      if (size > state.limit) return void socket.destroy()
      if (nl < 0) return
      const text = Buffer.concat(parts).toString('utf8')
      parts = []
      size = 0
      from = nl + 1
      line(text)
    }
  })
  return state
}

const parse = (text: string): any => {
  try {
    const m = JSON.parse(text)
    return m && typeof m === 'object' ? m : null
  } catch {
    return null
  }
}

function peer(socket: net.Socket): Peer & { take(m: any): void } {
  let handler: ((m: any) => void) | null = null
  const early: any[] = []
  return {
    send: (m) => { if (socket.writable) socket.write(JSON.stringify(m) + '\n') },
    onMessage: (f) => { handler = f; for (const m of early.splice(0)) f(m) },
    onClose: (f) => { if (socket.destroyed) f(); else socket.on('close', () => f()) },
    close: () => { socket.end(); setTimeout(() => socket.destroy(), 500).unref() },
    get backlog() { return socket.writableLength },
    take: (m) => { if (handler) handler(m); else early.push(m) }
  }
}

/** Starts the keeper's side. The pipe name is also the lock: a second keeper gets EADDRINUSE. */
export function serve(home: string, onPeer: (p: Peer) => void, version = PROTOCOL, name = ''): Promise<Server> {
  const key = secret(home), open = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    open.add(socket)
    socket.on('close', () => open.delete(socket)).on('error', () => {})
    const challenge = crypto.randomBytes(32).toString('hex')
    const timer = setTimeout(() => socket.destroy(), HELLO_MS)
    let known: ReturnType<typeof peer> | null = null
    const state = reader(socket, (text) => {
      const m = parse(text)
      if (known) return void (m && known.take(m))
      if (!m || m.v !== version || !HEX.test(String(m.challenge)) || !matches(m.proof, prove(key, 'app', challenge, m.challenge))) return void socket.destroy()
      clearTimeout(timer)
      state.limit = MESSAGE_MAX
      socket.write(JSON.stringify({ proof: prove(key, 'keeper', challenge, m.challenge) }) + '\n')
      known = peer(socket)
      onPeer(known)
    })
    socket.on('close', () => clearTimeout(timer))
    socket.write(JSON.stringify({ v: version, challenge }) + '\n')
  })
  return new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(pipeName(home, name), () => {
      server.off('error', reject)
      server.on('error', () => {})
      done({ close: () => new Promise((r) => { for (const s of open) s.destroy(); server.close(() => r()) }) })
    })
  })
}

/** Connects the app to a running keeper. Rejects with code "absent", "version" or "auth". */
export function connect(home: string, name = ''): Promise<Peer> {
  const key = secret(home)
  return new Promise((done, reject) => {
    const socket = net.connect(pipeName(home, name)), mine = crypto.randomBytes(32).toString('hex')
    const stop = (e: Error) => { clearTimeout(timer); socket.destroy(); reject(e) }
    const timer = setTimeout(() => stop(fail('auth', 'The keeper did not answer')), HELLO_MS)
    let theirs = '', known: ReturnType<typeof peer> | null = null
    const state = reader(socket, (text) => {
      const m = parse(text)
      if (known) return void (m && known.take(m))
      if (!theirs) {
        if (!m || !HEX.test(String(m.challenge))) return stop(fail('auth', 'That is not a shellBay keeper'))
        if (m.v !== PROTOCOL) return stop(fail('version', 'The running keeper is a different version'))
        theirs = m.challenge
        socket.write(JSON.stringify({ v: PROTOCOL, challenge: mine, proof: prove(key, 'app', theirs, mine) }) + '\n')
        return
      }
      if (!matches(m?.proof, prove(key, 'keeper', theirs, mine))) return stop(fail('auth', 'That is not a shellBay keeper'))
      clearTimeout(timer)
      state.limit = MESSAGE_MAX
      known = peer(socket)
      done(known)
    })
    socket.on('error', (e: NodeJS.ErrnoException) => stop(fail(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'absent' : 'auth', e.message)))
    socket.on('close', () => { if (!known) stop(fail('auth', 'The keeper closed the connection')) })
  })
}
