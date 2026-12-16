import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { client, newHome, until } from './helpers.ts'

const ID = '00000001-0000-4000-8000-000000000000'

test('a session keeps the latest request its agent reports', async () => {
  const home = newHome(), agent = path.join(home, 'agent.mjs')
  fs.writeFileSync(agent, `import fs from 'node:fs'
    const s = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--settings') + 1], 'utf8')), h = s.hooks.UserPromptSubmit[0].hooks[0]
    const say = (prompt) => fetch(h.url, { method: 'POST', headers: h.headers, body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: '${ID}', prompt }) })
    await say('Round the totals'); await say('<task-notification>done</task-notification>'); console.log('said .'); setInterval(() => {}, 1000)`)
  fs.writeFileSync(path.join(home, 'claude.cmd'), `@node "${agent}" %*`)
  const c = await client(home), s = await c.ask('create', { command: '.\\claude.cmd', cwd: home })
  await c.ask('attach', { id: s.id, cols: 100, rows: 30 })
  await until('it to have spoken', () => c.has(s.id, 'said .'))
  await until('the request', () => c.sessions.get(s.id)!.asked === 'Round the totals')
  await c.quit()
})
