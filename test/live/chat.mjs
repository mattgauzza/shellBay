// Sends one small message through the chat page to the real Claude and Codex. Run by hand: it uses the plan. The folder has to be trusted already.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from '../app/drive.mjs'

const folder = process.env.TRUSTED
for (const [agent, command] of [['claude', 'claude --model haiku'], ['codex', 'codex']]) test(`${agent} answers a message from the chat page`, { skip: !folder }, async () => {
  const home = newHome(); process.env.SHELLBAY_HISTORY = '1'
  const app = await launch(home), q = JSON.stringify
  try {
    const p = await app.page(), page = () => p.eval(`return document.querySelector('.reading-view')?.innerText??''`)
    await until('the window', async () => /Start a session|Open now/.test(await p.text()))
    const id = await p.eval(`return (await bay.ask('create',{command:${q(command)},cwd:${q(folder)}})).id`)
    await until('it in the list', () => p.eval(`const b=document.querySelector('[data-session="${id}"]');b?.click();return !!b`))
    await until('its chat button', () => p.eval(`const b=[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Chat');b?.click();return !!b`), 60_000)
    await until('the box', () => p.eval(`const t=document.querySelector('.composer textarea');t?.focus();return !!t`))
    await p.type('Reply with the word harbor in capitals and nothing else'); await p.key('Enter')
    await until('the answer', async () => /HARBOR/.test(await page()), 90_000)
    await until('its end', () => p.eval(`return ['done','idle'].includes((await bay.ask('rename',{id:${q(id)},title:'Live chat'})).status)`), 30_000)
    assert.equal(await p.eval(`return document.querySelectorAll('.reading-view article.you').length`), 1)
    await p.shot(path.join(import.meta.dirname, `../../out/shots/live-chat-${agent}.png`))
    p.close()
  } catch (e) {
    const p = await app.page()
    console.log(await p.eval(`const t=window.shellbayTerminal,b=t?.buffer.active;return document.querySelector('.stage')?.innerText+'\\n=== terminal\\n'+(b?Array.from({length:t.rows},(_,y)=>b.getLine(b.baseY+y)?.translateToString(true)).join('\\n'):'none')`))
    console.log(await p.eval(`return document.querySelector('.address')?.innerText`))
    throw e
  } finally { app.killTree(); await endKeeper(home); await until('its folder to be deleted, because it has read the chats of this PC', () => { try { fs.rmSync(home, { recursive: true, force: true }); return true } catch { return false } }, 60_000) }
})
