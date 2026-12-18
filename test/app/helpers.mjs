import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), ID = '00000001-0000-4000-8000-000000000000'

test('the agents a chat started are nested under it, and can be read', async () => {
  const home = newHome(), shop = path.join(home, 'storefront'), chats = path.join(home, 'c', 'projects', 'a'), sub = path.join(chats, ID, 'subagents')
  fs.mkdirSync(shop); fs.mkdirSync(sub, { recursive: true })
  const lines = (all) => all.map((l) => JSON.stringify(l)).join('\n') + '\n'
  fs.writeFileSync(path.join(chats, `${ID}.jsonl`), lines([{ type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'hi' } }, { type: 'ai-title', aiTitle: 'Fix cart total' }]))
  const meta = (id, m) => fs.writeFileSync(path.join(sub, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'general-purpose', spawnDepth: 1, model: 'haiku', ...m }))
  const helper = (id, ago, task, said, m) => {
    fs.writeFileSync(path.join(sub, `agent-${id}.jsonl`), lines([{ isSidechain: true, type: 'user', timestamp: new Date(Date.now() - ago * 60_000).toISOString(), message: { content: task } }, { isSidechain: true, type: 'assistant', message: { content: [{ type: 'text', text: said }] } }]))
    meta(id, m)
  }
  helper('a1', 9, 'Find every place that rounds', 'Three places round.', { description: 'Find the rounding', finished: true })
  helper('a2', 4, 'Check the tax on each order', 'Reading the tax table now.', { description: 'Check the tax' })
  helper('a3', 2, 'Look at the refunds', 'Opening refunds.', { description: 'Check refunds', parentAgentId: 'a2', spawnDepth: 2 })
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  const app = await launch(home)
  try {
    const p = await app.page(), of = (q) => p.eval(`return document.querySelector(${JSON.stringify(q)})?.innerText ?? ''`), click = (q, t) => p.eval(`[...document.querySelectorAll(${JSON.stringify(q)})].find(b=>b.innerText.includes(${JSON.stringify(t)})).click()`)
    await until('the chat', async () => /Fix cart total/.test(await p.text()))
    await click('aside .past-one', 'Fix cart total')
    await until('the working ones under it', async () => /Check the tax[\s\S]*Check refunds/.test(await of('.helpers'))).catch(async (e) => { throw new Error(`${e.message}: ${await p.text()}`) })
    assert.doesNotMatch(await of('.helpers'), /rounding/, 'one that is done is not in the list')
    assert.ok(await p.eval(`const [a,b]=[...document.querySelectorAll('.helper:not(.more)')].map(h=>h.querySelector('.dot').getBoundingClientRect().left);return b>a`), 'one started by another is further in')
    await click('.files [role="tab"], .files button', 'Agents')
    await until('all of them', async () => /2 working, 1 finished[\s\S]*Check the tax[\s\S]*Reading the tax table now[\s\S]*Check refunds[\s\S]*Find the rounding[\s\S]*Done/.test(await of('.agents')))
    await click('.helper', 'Check the tax')
    await until('what it did', async () => /Its task[\s\S]*Check the tax on each order[\s\S]*Reading the tax table now/.test(await of('.reading-view'))).catch(async (e) => { throw new Error(e.message + ': ' + await of('.reading-view')) })
    await p.shot(path.join(shots, 'agents.png'))
    meta('a2', { description: 'Check the tax', finished: true }); meta('a3', { description: 'Check refunds', parentAgentId: 'a2', finished: true })
    await until('the list to clear', async () => (await of('.helpers')) === '' && /3 finished/.test(await of('.agents')))
    await click('.reading-view button', 'Back to the session')
    await until('the terminal', async () => (await of('.reading-view')) === '')
    p.close()
  } finally { app.killTree(); await endKeeper(home) }
})
