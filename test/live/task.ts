// A real Claude, asked by a scheduled task. Run by hand: it uses the plan.
import { client, newHome, until } from '../helpers.ts'
const c = await client(newHome())
try {
  const s = await c.ask('task', { command: 'claude --model haiku', cwd: process.argv[2] ?? process.cwd(), title: 'Task test', prompt: 'Reply with "pine" & "apple" joined into one word\nand nothing else' })
  await c.ask('attach', { id: s.id, cols: 110, rows: 30 })
  await until('its answer', () => c.sessions.get(s.id)!.status === 'done', 90_000).catch((e) => console.log(e.message))
  const now = c.sessions.get(s.id)!
  console.log(now.status, now.note, '|', now.title, '|', now.asked, '|', /pineapple/i.test(c.text.get(s.id) ?? '') ? 'ANSWERED' : (c.text.get(s.id) ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-600))
} finally { await c.quit() }
