// A copy of a real chat gets an ID of its own and knows what was said, and the first one stays as it was. Run by hand: it uses the plan. TRUSTED is a folder the agent trusts.
import { client, newHome, sleep, until } from '../helpers.ts'
const codex = process.argv[2] === 'codex', c = await client(newHome(), () => {})
const say = async (id: string, text: string) => { c.peer.send({ t: 'write', id, data: `\x1b[200~${text}\x1b[201~` }); await sleep(900); c.peer.send({ t: 'write', id, data: '\r' }) }
const settled = (id: string) => ['done', 'idle'].includes(c.sessions.get(id)!.status)
const shown = (id: string) => (c.text.get(id) ?? '').replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*\x07)/g, ' ').replace(/ +/g, ' ').slice(-900)
process.on('uncaughtException', async (e) => { console.log(e.message, [...c.sessions.values()].map((s) => [s.status, s.note, s.chatId, shown(s.id)])); await c.quit(); process.exit(1) })
const one = await c.start(codex ? 'codex' : 'claude --model haiku', process.env.TRUSTED); await sleep(9000)
await say(one, 'The word is lantern. Use no tools. Reply only with ok.'); await sleep(4000); await until('the first answer', () => settled(one), 60_000)
const chat = c.sessions.get(one)!.chatId!
const two = await c.start(codex ? `codex fork ${chat}` : `claude --model haiku --resume ${chat} --fork-session`, process.env.TRUSTED); await sleep(9000)
console.log('before it is asked', c.sessions.get(two)!.chatId, c.sessions.get(two)!.started, c.sessions.get(two)!.status)
await say(two, 'Which word was it? Use no tools. Reply with it in capitals.'); await sleep(4000); await until('the second answer', () => settled(two), 60_000)
console.log('chats', chat, c.sessions.get(two)!.chatId, /LANTERN/.test(c.text.get(two) ?? ''))
await c.quit(); process.exit(c.sessions.get(two)!.chatId && c.sessions.get(two)!.chatId !== chat ? 0 : 1)
