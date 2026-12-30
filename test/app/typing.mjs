// Typing stays quick in a long chat: a key draws the message box, not every message above it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { endKeeper, engines, launch, newHome, sleep, until } from './drive.mjs'

test('A key typed in a long chat does not draw its messages again', async () => {
  const home = newHome(), { claude } = engines(home), q = JSON.stringify, ID = '00000001-0000-4000-8000-0000000000bb', cwd = path.join(home, 'shop')
  fs.mkdirSync(cwd)
  process.env.SHELLBAY_HISTORY = '1'; process.env.CLAUDE_CONFIG_DIR = path.join(home, 'c')
  const logs = path.join(home, 'c', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(logs, { recursive: true })
  const lines = Array.from({ length: 150 }, (_, i) => [
    { type: 'user', message: { role: 'user', content: `Question ${i}: why does the total differ?` } },
    { type: 'assistant', message: { id: `m${i}`, role: 'assistant', model: 'claude-fake-5', content: [{ type: 'text', text: `## Answer ${i}\n\nEach line was **rounded** first. See [cart.ts](cart.ts) and \`total()\`.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n\`\`\`js\nconst total = lines.map(round)\n\`\`\`` }], usage: { input_tokens: 10, output_tokens: 20 } } }
  ]).flat()
  fs.writeFileSync(path.join(logs, `${ID}.jsonl`), lines.map((l, i) => JSON.stringify({ uuid: `u${i}`, sessionId: ID, cwd, timestamp: new Date(Date.now() - 1e7 + i * 1000).toISOString(), ...l })).join('\n') + '\n')
  const app = await launch(home)
  try {
    const p = await app.page()
    await until('the window', async () => /Start a session/.test(await p.text()))
    const id = await p.eval(`return (await bay.ask('create',{command:${q(claude)},cwd:${q(cwd)},chatId:${q(ID)}})).id`)
    await p.eval(`document.querySelector('[data-session=${q(id)}]').click()`)
    await until('the long chat', () => p.eval(`return document.querySelectorAll('.reading-view article').length===300&&!!document.querySelector('.composer textarea:enabled')`))
    await sleep(500)
    // how long the page works on each key, in ms
    const key = await p.eval(`const f=document.querySelector('.composer textarea'),set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set,took=[];f.focus()
      for(let i=0;i<30;i++){const t=performance.now();set.call(f,f.value+'a');f.dispatchEvent(new Event('input',{bubbles:true}));await Promise.resolve();document.body.offsetHeight;took.push(performance.now()-t);await new Promise(r=>setTimeout(r,20))}
      return {middle:took.toSorted((a,b)=>a-b)[15],typed:f.value}`)
    assert.equal(key.typed, 'a'.repeat(30))
    // about 1 ms. It was 150 ms when each key drew all the messages
    assert.ok(key.middle < 30, `a key took ${key.middle.toFixed(1)} ms`)
  } finally { app.killTree(); await endKeeper(home) }
})
