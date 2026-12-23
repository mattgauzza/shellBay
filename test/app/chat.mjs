import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
const ID = '00000001-0000-4000-8000-000000000000'

test('A chat is written in like a message, and a question is answered with a click', async () => {
  const home = newHome(), shop = path.join(home, 'shop'), folder = path.join(home, 'c', 'projects', 'a'), bin = path.join(home, 'bin'), log = path.join(folder, `${ID}.jsonl`), told = path.join(home, 'told.txt')
  for (const d of [shop, folder, bin]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(shop, 'cart.ts'), 'x'); fs.writeFileSync(told, '')
  fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${path.join(import.meta.dirname, 'pretend.mjs')}" "${log}" "${told}" %*\r\n`)
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1' })
  const stamp = new Date(Date.now() - 3_600_000).toISOString()
  fs.writeFileSync(log, [
    { type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'Why is the total off?' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cd shop && npm test -- --grep "cart total" | head -5', description: 'Run the cart tests' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '4 passed\n1 failed: cart total is 10.01' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Each line was **rounded** first. See [cart.ts](cart.ts). Keys go in `.env.local`, not `npm test`.' }] } },
    { type: 'user', message: { content: '<cross-session-message from="uds:x" from-name="The painter" from-mode="prompting">\nWhich build has the new colors?\n</cross-session-message>' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'The painter asked which build has the new colors. I told it 0.4.' }] } },
    { type: 'ai-title', aiTitle: 'Cart total' }
  ].map((l) => JSON.stringify({ timestamp: stamp, ...l })).join('\n') + '\n')
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify, got = () => fs.readFileSync(told, 'utf8')
    const page = () => p.eval(`return document.querySelector('.reading-view')?.innerText??''`), field = () => p.eval(`return document.querySelector('.composer textarea')?.value??null`)
    const click = (text, within = 'body') => p.eval(`const b=[...document.querySelectorAll(${q(within + ' button')})].find(b=>b.innerText.trim()===${q(text)}||b.getAttribute('aria-label')===${q(text)});if(!b)throw new Error('no button '+${q(text)});b.click()`)
    const put = (text) => p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const id = await p.eval(`const s=await bay.ask('create',{command:${q(`& '${path.join(bin, 'claude.cmd')}'`)},chatId:${q(ID)},cwd:${q(shop)},title:'Cart total'});return s.id`)
    await p.eval(`document.querySelector('[data-session]').click()`)
    const size = () => p.eval(`const t=window.shellbayTerminal;return [t.cols,t.rows]`)
    await until('its box', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;return !!b&&/fix the tests/.test(b.getLine(b.baseY+3)?.translateToString()??'')`))
    const before = await size()
    await click('Chat', '.address')
    await until('the messages', async () => /Why is the total off\?[\s\S]*Run the cart tests[\s\S]*Each line was rounded first[\s\S]*Message from The painter[\s\S]*I told it 0\.4/.test(await page()))
    assert.deepEqual(await size(), before, 'the terminal behind it keeps its size')
    assert.ok(await p.eval(`return document.activeElement===document.querySelector('.composer textarea')`), 'it can be typed in at once')

    // what it ran, with its parts in color and what came of it
    await p.eval(`document.querySelector('.steps summary').click()`)
    await until('what it ran', async () => /Bash\s*\$\s*cd shop && npm test -- --grep "cart total" \| head -5\s*4 passed\s*1 failed/.test(await page()))
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.reading-view button.code-file')].map(b=>b.title)`), ['Open .env.local'], 'a file written as code opens')
    // Ctrl+F finds words in the chat
    await p.eval(`document.querySelector('.composer textarea').focus()`)
    await p.key('Ctrl+f')
    await until('the find bar', () => p.eval(`return document.activeElement===document.querySelector('.find input')`))
    await p.type('rounded')
    await until('a match', async () => /^1 of \d+$/.test(await p.eval(`return document.querySelector('.find .found')?.innerText??''`)))
    assert.equal(await p.eval(`return CSS.highlights.get('find-now')?.size`), 1)
    // each match has a mark beside the scroll bar, and the one shown stands out
    await until('the marks', () => p.eval(`const r=document.querySelector('.find-rail'),s=document.querySelector('.reading-view .scroll')?.getBoundingClientRect();return !!r&&r.querySelectorAll('i').length>=1&&!!r.querySelector('b')&&Math.abs(r.getBoundingClientRect().right-s.right)<2`))
    await p.shot(path.join(shots, 'chat-find.png'))
    await p.key('Escape')
    await until('it to close', () => p.eval(`return !document.querySelector('.find')&&document.activeElement===document.querySelector('.composer textarea')`))
    assert.deepEqual(await p.eval(`return ['cmd','str','opt','num'].map(k=>[...document.querySelectorAll('.steps .'+k)].map(e=>e.innerText).join(' '))`), ['cd npm head', '"cart total"', '--grep -5', ''])
    // the mark around a button is only for Tab
    const marked = () => p.eval(`return getComputedStyle(document.activeElement).outlineStyle`)
    await p.eval(`document.querySelector('.steps summary').focus()`); assert.equal(await marked(), 'none')
    await p.key('Tab'); assert.equal(await marked(), 'solid')
    await p.eval(`dispatchEvent(new PointerEvent('pointerdown'))`); assert.equal(await marked(), 'none')
    // a pinned message is at the top, also after the page was left
    assert.ok(await p.eval(`return !!document.querySelector('article:last-of-type [aria-label="Side chat"]')&&document.querySelectorAll('[aria-label="Side chat"]').length===1&&!!document.querySelector('[aria-label="Read aloud"]')`))
    await p.eval(`document.querySelector('article.agent [aria-label="Pin"]').click()`)
    await until('the pin', async () => /^1 pinned message/.test((await page()).trim()))
    await click('Terminal', '.address'); await click('Chat', '.address')
    await until('the pin again', async () => /^1 pinned message/.test((await page()).trim()))
    await until('the messages again', () => p.eval(`return !!document.querySelector('.steps')`))
    await p.eval(`document.querySelector('.pins summary').click();document.querySelector('.pins details summary').click();document.querySelectorAll('.steps').forEach(e=>e.open=true)`)
    await until('the whole message', () => p.eval(`return /rounded first/.test(document.querySelector('.pins details > div').innerText)`))
    await p.shot(path.join(shots, 'chat-tools.png'))
    await p.eval(`document.querySelector('.pins details button').click()`)
    await until('no pin', () => p.eval(`return !document.querySelector('.pins')`))
    await p.eval(`document.querySelector('.composer textarea').focus()`)

    // two lines, sent with Enter
    await p.type('fix the cart'); await p.key('Shift+Enter'); await put('fix the cart\nand "test" it'); await p.key('Enter')
    await until('the message', () => got().includes(q('fix the cart\nand "test" it')))
    assert.equal(await field(), '')
    await until('that it works', async () => /Working\s*\d+ s\b/.test(await page()), 8000)
    await until('the answer', async () => /Done with fix the cart/.test(await page()) && !/Working/.test(await page()))
    assert.equal(await p.eval(`return document.querySelectorAll('.reading-view article.you').length`), 2, 'it is there once')
    await until('the model', async () => /shop[\s\S]*Opus 5\.5/.test(await p.eval(`return document.querySelector('.composer footer').innerText`)))
    await p.shot(path.join(shots, 'chat.png'))

    // a question: nothing can be sent into it
    await put('ask'); await p.key('Enter')
    await until('the question', async () => /Do you want to proceed\?/.test(await page()))
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.asks-you div button span')].map(b=>b.innerText)`), ['Yes', 'Yes, and do not ask again for: npm *', 'No'])
    await put('not an answer'); await p.key('Enter'); await sleep(700)
    assert.ok(!/picked|not an answer/.test(got()), 'Enter does not answer it')
    await p.shot(path.join(shots, 'chat-question.png'))
    await p.eval(`document.querySelectorAll('.asks-you div button')[2].click()`)
    await until('the third answer', () => got().includes('[picked 3]')).catch(async (e) => { throw new Error(`${e.message} | told: ${got().slice(-200)} | asks: ${await p.eval(`return document.querySelector('.asks-you')?.innerText`)} | rows: ${await p.eval(`const b=window.shellbayTerminal?.buffer.active;return b?[...Array(14)].map((_,y)=>b.getLine(b.baseY+y)?.translateToString(true)).join(' / '):'none'`)}`) })
    await until('the question to leave', async () => !/Do you want to proceed/.test(await page()))
    assert.equal(await field(), 'not an answer', 'what was typed is kept')
    const kept = await field()
    await put('')

    // Claude's own questions: an answer can be typed, and more than one can be ticked
    await put('quiz'); await p.key('Enter')
    await until('the first question', async () => /Which fruit\?/.test(await page()) && await p.eval(`return !!document.querySelector('.asks-you input[type=text]')`))
    await p.shot(path.join(shots, 'chat-quiz-type.png'))
    await p.eval(`const i=document.querySelector('.asks-you input[type=text]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'mango');i.dispatchEvent(new Event('input',{bubbles:true}))`)
    await click('Send answer', '.asks-you')
    await until('the second question', async () => /Which colors\?/.test(await page()))
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.asks-you label')].map(l=>l.innerText.trim())`), ['Red\nChoose red', 'Blue\nChoose blue'])
    await p.eval(`document.querySelectorAll('.asks-you label input')[0].click();document.querySelectorAll('.asks-you label input')[1].click()`)
    assert.ok(!/Submit/.test(await p.eval(`return document.querySelector('.asks-you pre').innerText`)), 'its row of tabs is left out')
    await p.shot(path.join(shots, 'chat-quiz-many.png'))
    await click('Next', '.asks-you')
    await until('both answers', () => got().includes('[answered mango Red+Blue]'))
    await until('the questions gone', async () => /Got Red\+Blue/.test(await page()) && !(await p.eval(`return !!document.querySelector('.asks-you')`)))
    await until('the answers in the chat', async () => /You answered its questions\s*Which fruit\?\s*mango\s*Which colors\?\s*Red, Blue/.test(await page()))
    await put(kept)

    // stop, a command, and text that was left in the terminal
    await put('slow'); await p.key('Enter')
    await until('the stop button', () => p.eval(`return !!document.querySelector('.composer [aria-label=Stop]')`))
    assert.equal(await p.eval(`return document.querySelector('.lap').getBoundingClientRect().width`), 35, 'the wave is small')
    await p.eval(`for(const a of document.querySelector('.at-work').getAnimations({subtree:true})){a.pause();a.currentTime=600}`)
    await p.shot(path.join(shots, 'chat-working.png'))
    await click('Stop', '.composer')
    await until('it to stop', () => got().includes('[stopped]'))
    await put('/compact'); await until('the send button', () => p.eval(`return !!document.querySelector('.composer [aria-label=Send]:enabled')`)); await p.key('Enter')
    await until('the command', async () => got().includes('"/compact"') && /Sent \/compact\./.test(await page()))
    // what is under the box can be clicked
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.composer footer button')].map(b=>b.innerText.trim()).slice(0,1)`), ['shop'])
    // what Claude suggests to say next shows in the box, and Tab writes it out
    await put('what next'); await p.key('Enter')
    await until('its suggestion', async () => got().includes('"what next"') && /^merge and push the branch/.test(await p.eval(`return document.querySelector('.composer textarea').placeholder`)))
    await p.shot(path.join(shots, 'chat-suggestion.png'))
    await p.eval(`document.querySelector('.composer textarea').focus()`); await p.key('Tab')
    await until('it written out', async () => (await field()) === 'merge and push the branch')
    await put('')
    // words picked in an answer are quoted: a tag while it is written, the whole words when it is sent
    await p.eval(`const a=[...document.querySelectorAll('.reading-view article.agent')].at(-1),r=document.createRange();r.selectNodeContents(a.querySelector('p'));getSelection().removeAllRanges();getSelection().addRange(r)`)
    await until('the quote button', () => p.eval(`return !!document.querySelector('.quote-it')`))
    await p.shot(path.join(shots, 'chat-quote.png'))
    await p.eval(`[...document.querySelectorAll('.quote-it button')].find((b)=>b.innerText.trim()==='Quote').click()`)
    await until('the tag in the box', async () => (await field()) === '[quote 1] ')
    // a tag is one thing to the keys: the arrows step over it, and backspace takes it whole
    const caret = () => p.eval(`return document.querySelector('.composer textarea').selectionStart`)
    await p.eval(`const t=document.querySelector('.composer textarea');t.focus();t.setSelectionRange(10,10)`)
    await p.type('yes')
    await p.eval(`const t=document.querySelector('.composer textarea');t.setSelectionRange(9,9)`)
    await p.key('ArrowLeft'); await sleep(60)
    assert.equal(await caret(), 0, 'arrow left from after the tag goes to before it')
    await p.key('ArrowRight'); await sleep(60)
    assert.equal(await caret(), 9, 'arrow right from before the tag goes to after it')
    await p.eval(`const t=document.querySelector('.composer textarea');t.setSelectionRange(t.value.length,t.value.length)`)
    for (let i = 0; i < 4; i++) { await p.key('Backspace'); await sleep(60) }
    assert.equal(await field(), '[quote 1]', 'backspace takes the words and the space one at a time')
    await p.key('Backspace'); await sleep(60)
    assert.equal(await field(), '', 'one more takes the whole tag')
    await p.eval(`[...document.querySelectorAll('.reading-view article.agent')].at(-1)`)
    await p.eval(`const a=[...document.querySelectorAll('.reading-view article.agent')].at(-1),r=document.createRange();r.selectNodeContents(a.querySelector('p'));getSelection().removeAllRanges();getSelection().addRange(r)`)
    await until('the quote button again', () => p.eval(`return !!document.querySelector('.quote-it')`))
    await p.eval(`[...document.querySelectorAll('.quote-it button')].find((b)=>b.innerText.trim()==='Quote').click()`)
    await until('the tag in the box again', async () => (await field()) === '[quote 1] ')
    // so does a word at a time, with ctrl, from the space after it
    await p.eval(`const t=document.querySelector('.composer textarea');t.focus();t.setSelectionRange(10,10)`)
    await p.key('Ctrl+Backspace'); await sleep(60)
    assert.equal(await field(), '', 'ctrl and backspace take the whole tag')
    await p.eval(`const a=[...document.querySelectorAll('.reading-view article.agent')].at(-1),r=document.createRange();r.selectNodeContents(a.querySelector('p'));getSelection().removeAllRanges();getSelection().addRange(r)`)
    await until('the quote button once more', () => p.eval(`return !!document.querySelector('.quote-it')`))
    await p.eval(`[...document.querySelectorAll('.quote-it button')].find((b)=>b.innerText.trim()==='Quote').click()`)
    await until('the tag in the box once more', async () => (await field()) === '[quote 1] ')
    await put('is [quote 1] right?'); await p.key('Enter')
    await until('the whole quote sent', () => got().includes('is [quote 1] right?\\n\\n[quote 1] is from your earlier reply:\\n\\"\\"\\"\\nDone with what next'))
    await until('the quote shown under the message', async () => /\[quote 1\]\s*Done with what next/.test(await p.eval(`return [...document.querySelectorAll('.reading-view article.you blockquote.quoted')].map(b=>b.innerText).join('|')`)))
    await until('its answer', async () => /Done with is \[quote 1\] right\?/.test(await page()))
    await p.shot(path.join(shots, 'chat-quoted.png'))
    await click('Opus 5.5', '.composer footer')
    await until('the model command', async () => got().includes('"/model"') && /Sent \/model\./.test(await page()))
    await p.eval(`bay.write(${q(id)},'half a thou')`); await until('it in the box', () => p.eval(`const b=window.shellbayTerminal.buffer.active;return /half a thou/.test(b.getLine(b.baseY+3).translateToString())`))
    await put('hello'); await p.key('Enter')
    await until('why it was not sent', async () => /box already has text that was not sent: “half a thou”/.test(await page()))
    assert.equal(await field(), 'hello'); assert.ok(!got().includes('hello'))

    // the terminal and back, also after it ended
    await click('Terminal', '.address')
    await until('the terminal', () => p.eval(`return !document.querySelector('.reading-view')&&getComputedStyle(document.querySelector('.term')).visibility==='visible'`))
    await click('Chat', '.address')
    await until('what was typed', async () => (await field()) === 'hello')
    await p.eval(`bay.write(${q(id)},'\\x03')`)
    await until('that it ended', async () => /Send a message to continue/.test(await p.text()))
    await put('are you back?'); await p.key('Enter')
    await until('it to go on and get the message', () => got().includes('"are you back?"'), 30_000).catch(async (e) => { throw new Error(`${e.message} | field: ${await field()} | page end: ${(await page()).slice(-300)} | buttons: ${await p.eval(`return [...document.querySelectorAll('.composer button')].map(b=>(b.getAttribute('aria-label')||b.innerText)+(b.disabled?'(off)':'')).join(',')`)} | suggest: ${await p.eval(`return !!document.querySelector('[id=suggest]')`)} | ended: ${await p.eval(`return document.querySelector('.composer textarea').placeholder`)} | rows: ${await p.eval(`const b=window.shellbayTerminal?.buffer.active;return b?[...Array(10)].map((_,y)=>b.getLine(b.baseY+y)?.translateToString(true)).join(' / '):'none'`)}`) })
    p.close()
  } catch (e) {
    const p = await app.page().catch(() => null)
    if (p) { await p.shot(path.join(shots, 'chat-failed.png')); e.message += '\n' + await p.eval(`return document.querySelector('main').innerText`) + '\n' + fs.readFileSync(told, 'utf8') }
    throw e
  } finally { app.killTree(); await endKeeper(home) }
})
