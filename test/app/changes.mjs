import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const ID = '00000002-0000-4000-8000-000000000000'

test('What the agent changed shows in the chat and can be undone, and a message waits while it works', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a'), bin = path.join(home, 'bin'), log = path.join(folder, `${ID}.jsonl`), told = path.join(home, 'told.txt')
  for (const d of [shop, folder, bin]) fs.mkdirSync(d, { recursive: true })
  const cart = path.join(shop, 'cart.ts'), notes = path.join(shop, 'notes.md')
  fs.writeFileSync(cart, 'const total = round(sum)\r\nexport default total\r\n'); fs.writeFileSync(notes, '# Notes\n'); fs.writeFileSync(told, '')
  fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${path.join(import.meta.dirname, 'pretend.mjs')}" "${log}" "${told}" %*\r\n`)
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1', PATH: `${bin};${process.env.PATH}` })
  const at = (m) => new Date(Date.now() - 3_600_000 + m * 60_000).toISOString()
  fs.writeFileSync(log, [
    { type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'Plan the cart fix' }, timestamp: at(0) },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'p', name: 'ExitPlanMode', input: { plan: '## Fix the total\n1. Round once at the end\n2. Add a test' } }] }, timestamp: at(1) },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Here is the plan.' }] }, timestamp: at(2) },
    { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', timestamp: at(3) },
    { type: 'user', isCompactSummary: true, message: { content: 'This session is being continued. The cart rounds each line.' }, timestamp: at(3) },
    { type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'Go ahead' }, timestamp: at(4) },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: cart, old_string: 'const total = sum', new_string: 'const total = round(sum)' } }, { type: 'tool_use', id: 'w', name: 'Write', input: { file_path: notes, content: '# Notes\n' } }, { type: 'tool_use', id: 't', name: 'TodoWrite', input: { todos: [{ content: 'Round once', status: 'completed' }, { content: 'Add a test', status: 'in_progress' }] } }] }, timestamp: at(5) },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'w', content: `File created successfully at: ${notes}` }] }, timestamp: at(5) },
    { type: 'api-request', querySource: 'repl_main_thread', params: { output_config: { effort: 'high' } }, timestamp: at(6) },
    { type: 'assistant', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 4000, output_tokens: 20 }, content: [{ type: 'text', text: 'Rounded once at the end.' }] }, timestamp: at(6) },
    { type: 'ai-title', aiTitle: 'Cart fix', timestamp: at(6) }
  ].map((l) => JSON.stringify(l)).join('\n') + '\n')
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify, got = () => fs.readFileSync(told, 'utf8')
    const page = () => p.eval(`const v=document.querySelector('.reading-view'),m=v?.querySelector('.composer .marks');return v?(m?v.innerText.replace(m.innerText,''):v.innerText):''`), field = () => p.eval(`return document.querySelector('.composer textarea')?.value??null`)
    const click = (text, within = 'body') => p.eval(`const b=[...document.querySelectorAll(${q(within + ' button')})].find(b=>b.innerText.trim()===${q(text)}||b.getAttribute('aria-label')===${q(text)});if(!b)throw new Error('no button '+${q(text)});b.click()`)
    const put = (text) => p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:${q(`& '${path.join(bin, 'claude.cmd')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Cart fix'})`)
    await p.eval(`document.querySelector('[data-session]').click()`)
    await until('its box', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;return !!b&&/fix the tests/.test(b.getLine(b.baseY+3)?.translateToString()??'')`))
    await click('Chat', '.address')

    // a plan, where the chat was summarized, what changed in each file, and the latest to-do list
    await until('the chat', async () => /Plan\s*Fix the total[\s\S]*Round once at the end[\s\S]*summarized here to make room[\s\S]*Go ahead[\s\S]*Edited\s*cart\.ts\s*\+1\s*-1[\s\S]*Created\s*notes\.md\s*\+1[\s\S]*To-do list\s*1 of 2 done[\s\S]*Rounded once/.test(await page()))
    assert.ok(!/This session is being continued/.test(await p.eval(`return [...document.querySelectorAll('.reading-view article.you')].map(a=>a.innerText).join()`)), 'the summary is not shown as something you said')
    assert.deepEqual(await p.eval(`return [...document.querySelector('.change pre.diff').children].map(s=>s.className+' '+s.innerText.trim())`), ['del const total = sum', 'add const total = round(sum)'])
    await p.eval(`document.querySelector('.summarized summary').click()`)
    await until('the summary', async () => /The cart rounds each line/.test(await page()))
    await p.shot(path.join(shots, 'chat-changes.png'))

    // undo puts the file back as it was, and only once
    await p.eval(`[...document.querySelectorAll('.change')].find(c=>/cart\\.ts/.test(c.innerText)).querySelector('header > button:not(.link)').click()`)
    await until('it undone', async () => /Edited\s*cart\.ts\s*\+1\s*-1\s*Undone/.test(await page()))
    assert.equal(fs.readFileSync(cart, 'utf8'), 'const total = sum\r\nexport default total\r\n', 'the file has its own line ends')

    // how hard it thinks, and a way to change it
    await until('its effort', async () => /High effort/.test(await p.eval(`return document.querySelector('.composer footer').innerText`)))
    await click('High effort', '.composer footer')
    await until('the levels', async () => /Low effort[\s\S]*Max effort/.test(await p.eval(`return document.querySelector('#suggest')?.innerText??''`)))
    await p.eval(`[...document.querySelectorAll('#suggest [role=option]')].find(o=>/^Low effort/.test(o.innerText)).click()`)
    await until('the effort command', () => got().includes('"/effort low"'))

    // a message waits while it works: it can be changed, taken back, or sent now
    const send = async (text) => { await put(text); await until('the send button', () => p.eval(`return !!document.querySelector('.composer [aria-label=Send]:enabled')`)); await click('Send', '.composer') }
    await send('slow')
    await until('it to work', () => p.eval(`return !!document.querySelector('.composer [aria-label=Stop]')`))
    await send('and the tax')
    await until('it waiting', async () => /and the tax\s*Waits until Claude is done\.\s*Send now\s*Edit\s*Remove/.test(await page()))
    await p.shot(path.join(shots, 'chat-waiting.png'))
    await click('Edit', '.reading-view footer.held')
    await until('it back in the box', async () => (await field()) === 'and the tax' && !/Waits until/.test(await page()))
    await send('and the tax')
    await until('it waiting again', async () => /Waits until Claude is done/.test(await page()))
    await click('Send now', '.reading-view footer.held')
    await until('it sent while it works', () => got().includes('"and the tax"'))
    await send('never mind')
    await until('one more waiting', async () => /never mind\s*Waits until/.test(await page()))
    await click('Remove', '.reading-view footer.held')
    await until('it gone', async () => !/never mind/.test(await page()))
    await click('Stop', '.composer')
    await until('it to stop', () => got().includes('[stopped]'))
    assert.ok(!got().includes('never mind'), 'what was taken back was never sent')

    // the tools it is connected to, in the side panel
    await p.eval(`if(!document.querySelector('.files'))document.querySelector('[aria-label="Files"]').click()`)
    await until('the tools tab', () => p.eval(`return [...document.querySelectorAll('.files .views button')].some(b=>b.innerText==='Tools')`))
    await click('Tools', '.files .views')
    await until('its tools', async () => /claude\.ai Slack\s*Needs sign-in[\s\S]*notes\s*Connected/.test(await p.eval(`return document.querySelector('.files .connected-tools')?.innerText??''`)))
    await p.shot(path.join(shots, 'tools-panel.png'))

    // going back to before a message undoes what came after it, in a new session with that message in its box
    await p.eval(`[...document.querySelectorAll('.reading-view article.you')].find(a=>/Go ahead/.test(a.innerText)).querySelector('[aria-label=Rewind]').click()`)
    await until('what will happen', async () => /Go back to before this message\?[\s\S]*notes\.md[\s\S]*The change Claude made to it is undone\./.test(await p.eval(`return document.querySelector('dialog')?.innerText??''`)))
    assert.ok(!/cart\.ts/.test(await p.eval(`return document.querySelector('dialog').innerText`)), 'what was already undone is not undone again')
    await p.shot(path.join(shots, 'chat-rewind.png'))
    await click('Go back', 'dialog')
    await until('the new session', async () => /Rewind: Cart fix/.test(await p.eval(`return document.querySelector('.tab.on')?.innerText??''`)) && (await field()) === 'Go ahead', 30_000)
    assert.ok(!fs.existsSync(notes), 'the file it made is gone')
    assert.equal(fs.readFileSync(cart, 'utf8'), 'const total = sum\r\nexport default total\r\n')
    await until('the copy up to the message before', async () => /Here is the plan\./.test(await page()) && !/Go ahead/.test(await page()), 30_000)
    p.close()
  } catch (e) {
    const p = await app.page().catch(() => null)
    if (p) { await p.shot(path.join(shots, 'changes-failed.png')); e.message += '\n' + await p.eval(`const b=window.shellbayTerminal?.buffer.active;let t='';for(let i=0;b&&i<b.length;i++)t+=b.getLine(i).translateToString().trimEnd()+'\\n';return t.trim()`) + '\n' + await p.eval(`return document.querySelector('main').innerText`) + '\n' + fs.readFileSync(told, 'utf8') }
    throw e
  } finally { app.killTree(); await endKeeper(home) }
})
