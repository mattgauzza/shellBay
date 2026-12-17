// A real Claude that leaves a program running is done when its turn is. Run by hand: it uses the plan. TRUSTED is a folder Claude trusts.
import { client, newHome, sleep, until } from '../helpers.ts'
const c = await client(newHome(), () => {}), id = await c.start('claude --model haiku --permission-mode bypassPermissions', process.env.TRUSTED), now = () => c.sessions.get(id)!
await sleep(7000)
c.peer.send({ t: 'write', id, data: '\x1b[200~Run "ping -n 90 127.0.0.1" with the Bash tool and run_in_background true. Then reply with the one word ok.\x1b[201~' }); await sleep(900)
c.peer.send({ t: 'write', id, data: '\r' })
await until('it to work', () => now().status === 'working', 20_000)
let last = ''; for (const end = Date.now() + 50_000; Date.now() < end; await sleep(300)) if (now().status !== last) { last = now().status; console.log(new Date().toISOString().slice(14, 19), last) }
await c.quit(); process.exit(last === 'working' ? 1 : 0)
