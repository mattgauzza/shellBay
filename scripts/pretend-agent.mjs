// Stands in for an agent in the pictures: prints a made-up screen, and reports to shellBay the way the real one does.
import fs from 'node:fs'

const [agent, name, ...rest] = process.argv.slice(2), args = rest.join('\n')
const scene = JSON.parse(fs.readFileSync(new URL('scenes.json', `file:///${process.env.SCENES}/`), 'utf8'))[name]
const after = (flag) => rest[rest.indexOf(flag) + 1]
process.stdout.write(`\x1b]0;${scene.title}\x07${scene.screen.replaceAll('\n', '\r\n')}`)
if (agent === 'claude' && args.includes('--settings')) {
  const [{ hooks: [{ url, headers }] }] = JSON.parse(fs.readFileSync(after('--settings'), 'utf8')).hooks.Stop
  const chat = after('--session-id')
  for (const e of scene.events) await fetch(url, { method: 'POST', headers, body: JSON.stringify({ session_id: chat, ...e }) })
}
if (agent === 'codex') {
  const id = scene.chat, title = (state) => process.stdout.write(`\x1b]0;${state} | ${id.slice(0, 8)}... | ${scene.title}\x07`)
  process.stdout.write(`\x1b]0;Starting | ${id.slice(0, 8)}... | ${id}\x07`)
  title('Working')
  if (scene.done) setTimeout(() => { process.stdout.write(`\x1b]9;${scene.done}\x07`); title('Ready') }, 400)
}
setInterval(() => {}, 1000)
