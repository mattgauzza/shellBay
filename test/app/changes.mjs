import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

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
    // what it is doing right now is read from its screen, before its file says so
    const work = () => p.eval(`return document.querySelector('.at-work')?.innerText??'none'`)
    await until('the step it runs', async () => /Working[\s\S]*2\.3k tokens[\s\S]*Running a command:\s*npm test -- cart/.test(await work())).catch(async (e) => { throw new Error(`${e.message} | it says: ${await work()}`) })
    // the step it runs says how long it has been running
    await until('how long the step runs', async () => /Running a command:\s*npm test -- cart\s*\d+ s/.test(await work())).catch(async (e) => { throw new Error(`${e.message} | it says: ${await work()}`) })
    // while it works, its to-do list stays in sight just above what it is doing, and says it was made before your last message
    const list = () => p.eval(`const t=document.querySelector('.reading-view .todo'),w=document.querySelector('.at-work'),you=[...document.querySelectorAll('.reading-view article.you')].at(-1);return [!!t&&!!(t.compareDocumentPosition(w)&Node.DOCUMENT_POSITION_FOLLOWING),!!t&&!!(you.compareDocumentPosition(t)&Node.DOCUMENT_POSITION_FOLLOWING),t?.querySelector('h3')?.innerText.replace(/\\s+/g,' ').trim()]`)
    // what it does can show a moment before your message is in its chat
    await until('the list to say it is from before', async () => /from before your last message/.test((await list())[2])).catch(() => {})
    assert.deepEqual(await list(), [true, true, 'To-do list from before your last message 1 of 2 done'])
    // a long command is cut short, and what it does stays on one line beside it
    assert.ok(await p.eval(`const s=document.querySelector('.at-work .doing-step'),c=s.querySelector('code');c.textContent='empirical memory query --match "a long search that goes on and on" '.repeat(6);const h=[...s.childNodes].find((n)=>n.nodeType===1&&n.tagName!=='CODE'&&n.tagName!=='I')??null;await new Promise((r)=>setTimeout(r,30));const r=document.createRange();r.setStart(s,1);r.setEnd(s,1);const lines=h?h.getClientRects().length:new Set([...s.childNodes].filter((n)=>n.nodeType===3).flatMap((n)=>{const q=document.createRange();q.selectNodeContents(n);return [...q.getClientRects()].map((x)=>Math.round(x.top))})).size;return lines===1&&c.scrollWidth>c.clientWidth`), 'what it does stays on one line')
    // the crab keeps its track beside a long command, not squeezed
    assert.equal(await p.eval(`const r=document.querySelector('.at-work .doing-step .crab').getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height)`), '48x15')
    await p.shot(path.join(shots, 'chat-doing.png'))
    await send('and the tax')
    await until('it waiting', async () => /and the tax\s*Goes by itself when Claude is done working\.\s*Send now/.test(await page()))
    // Send now in words, Edit and Remove as icons, and the three always stay together on one line
    assert.deepEqual(await p.eval(`const f=document.querySelector('.reading-view footer.held'),b=[...f.querySelectorAll('button')];return [b.map((x)=>x.innerText.trim()||x.getAttribute('aria-label')),b.slice(1).every((x)=>!x.innerText.trim()&&x.querySelector('svg')),new Set(b.map((x)=>Math.round(x.getBoundingClientRect().top+x.getBoundingClientRect().height/2))).size]`), [['Send now', 'Edit', 'Remove'], true, 1])
    await p.shot(path.join(shots, 'chat-waiting.png'))
    // on the terminal it says so too, and it can be opened in the chat from there
    await p.eval(`[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Terminal').click()`)
    await until('the strip on the terminal', async () => /Waits to go to Claude\s*and the tax\s*Goes when Claude is done working/.test(await p.eval(`return document.querySelector('.waiting-strip')?.innerText??''`)))
    await p.shot(path.join(shots, 'terminal-waiting.png'))
    await click('Open in chat', '.waiting-strip')
    await until('the chat again', async () => /and the tax\s*Goes by itself when Claude/.test(await page()))
    await click('Edit', '.reading-view footer.held')
    await until('it back in the box', async () => (await field()) === 'and the tax' && !/Goes by itself when/.test(await page()))
    await send('and the tax')
    await until('it waiting again', async () => /Goes by itself when Claude is done/.test(await page()))
    await click('Send now', '.reading-view footer.held')
    await until('it sent while it works', () => got().includes('"and the tax"'))
    await send('never mind')
    await until('one more waiting', async () => /never mind\s*Goes by itself when/.test(await page()))
    await click('Remove', '.reading-view footer.held')
    await until('it gone', async () => !/never mind/.test(await page()))
    // messages waiting together go out together, as one, a blank line between them
    await send('the railing bins')
    await send('and the mattress height')
    await until('both waiting', async () => (await page()).split('Goes by itself when').length === 3)
    const escs = () => got().split('[esc]').length - 1, before = escs()
    await p.eval(`const b=[...document.querySelectorAll('.composer button')].find(b=>b.getAttribute('aria-label')==='Stop');b.click();b.click()`)
    await until('it to stop', () => got().includes('[stopped]'))
    assert.equal(escs() - before, 1, 'a second click right after does not press it again')
    await until('it not working anymore', () => p.eval(`return !document.querySelector('.at-work')`), 6000)
    await until('both sent as one', () => got().includes(JSON.stringify('the railing bins\n\nand the mattress height')))
    await until('one message in the chat', async () => !/Goes by itself when/.test(await page()) && /the railing bins\s*and the mattress height\s*Dec/.test(await page()) && (await page()).split('and the mattress height').length === 2)

    // arrow up in an empty message box brings back what you sent before, newest first, and arrow down goes forward again to what you were typing
    const yours = await p.eval(`return [...document.querySelectorAll('.reading-view article.you .asis')].map((a)=>a.innerText.trim()).filter(Boolean)`)
    await p.eval(`document.querySelector('.composer textarea').focus()`)
    await p.type('not sent yet')
    await p.eval(`const t=document.querySelector('.composer textarea');t.setSelectionRange(0,0)`)
    const steps = []
    for (const k of ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']) { await p.key(k); await sleep(60); steps.push(await field()) }
    assert.deepEqual(steps.map((t) => t.replace(/\s+/g, ' ')), [yours.at(-1), yours.at(-2), yours.at(-1), 'not sent yet'].map((t) => t.replace(/\s+/g, ' ')))
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))`)
    // on the second row of a message that wraps, arrow up moves up a row in it and does not bring back an old one
    const long = 'a message long enough that it wraps onto a second row in the box, '.repeat(3).trim()
    await p.type(long)
    await p.key('ArrowUp'); await sleep(60)
    assert.equal(await field(), long, 'still what you were typing')
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))`)

    // text left in its box from the terminal stops a message, and the chat says what it is and can clear it
    await p.eval(`window.shellbayTerminal.paste('half typed')`)
    await until('the text in its box', () => p.eval(`const b=window.shellbayTerminal.buffer.active;return [...Array(12)].some((_,y)=>/> half typed/.test(b.getLine(b.baseY+y)?.translateToString()??''))`))
    await send('the real one')
    await until('why it did not go', async () => /box already has text that was not sent: “half typed”/.test(await page()))
    // the button comes once the box has been read again after the send
    await until('the button to clear it', () => p.eval(`return [...document.querySelectorAll('.composer button')].some((b)=>b.innerText.trim()==='Clear it')`))
    await click('Clear it', '.composer')
    await until('the box empty', () => p.eval(`const b=window.shellbayTerminal.buffer.active;return ![...Array(12)].some((_,y)=>/half typed/.test(b.getLine(b.baseY+y)?.translateToString()??''))`))
    await until('the message back in the field', async () => /the real one/.test(await field()))
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))`)

    // after Escape, Claude puts a message that was still waiting back in its box. It is one of yours, so it goes with the next one
    await p.eval(`window.shellbayTerminal.paste('and the tax')`)
    await until('your message back in its box', () => p.eval(`const b=window.shellbayTerminal.buffer.active;return [...Array(12)].some((_,y)=>/> and the tax/.test(b.getLine(b.baseY+y)?.translateToString()??''))`))
    await send('streaky was worse')
    await until('both sent as one', () => got().includes(JSON.stringify('and the tax\n\nstreaky was worse')))
    assert.doesNotMatch(await page(), /box already has text/)
    await until('it done', () => p.eval(`return !document.querySelector('.at-work')`), 6000)

    // an edit it asks to make shows whole before it is allowed
    await send('edit ask')
    await until('the change it asks for', () => p.eval(`const c=document.querySelector('.asks-you section.change');return !!c&&c.dataset.file.endsWith('cart.ts')`))
    await p.shot(path.join(shots, 'chat-edit-ask.png'))
    await p.eval(`document.querySelectorAll('.asks-you > div button')[2].click()`)
    await until('it answered', () => got().includes('[picked 3]'))
    await until('the card gone', () => p.eval(`return !document.querySelector('.asks-you')`))

    // what it is writing shows while it writes, and only once when its message is saved
    await send('write')
    await until('the words it writes', async () => /The cart rounds each line, then adds them up\.[\s\S]*Working/.test(await page()) && await p.eval(`return !!document.querySelector('article.draft')`))
    await until('its message saved', async () => !(await p.eval(`return !!document.querySelector('article.draft')`)) && (await page()).split('The cart rounds each line').length === 2, 9000)

    // how much of its plan it has used, from its status line
    await until('its plan ring', () => p.eval(`return !!document.querySelector('.composer .limits .ring.some')`))
    await p.eval(`document.querySelector('.composer .limits .ring').click()`)
    await until('its limits', () => p.eval(`return /Plan usage limits · Claude[\\s\\S]*5-hour limit[\\s\\S]*Resets at[\\s\\S]*18%[\\s\\S]*Weekly · all models[\\s\\S]*79%/.test(document.querySelector('.limits-card')?.innerText??'')`))
    // each bar is filled as far as it is used, from the left
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.limits-card .limit')].map((l)=>{const b=l.querySelector('.meter').getBoundingClientRect(),i=l.querySelector('.meter i').getBoundingClientRect();return [Math.round((i.width/b.width)*100),Math.round(i.left-b.left),getComputedStyle(l.querySelector('.meter')).webkitAppRegion||'none']})`), [[18, 0, 'none'], [79, 0, 'none']])
    await p.shot(path.join(shots, 'chat-limits.png'))
    await p.key('Escape')
    await until('the card closed', () => p.eval(`return !document.querySelector('.limits-card')`))

    // the words drawn behind the box wrap exactly where the box does, so the cursor and the height match what is seen
    assert.deepEqual(await p.eval(`const f=document.querySelector('.composer textarea'),m=document.querySelector('.composer .marks'),set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set,words='Beautyrest 12" BR800 Medium Mattress\\nis this a good mattress?\\nwe bought an ikea mattress and it\\'s aweful before it\\'s so hard no one likes it and we need the ability to add some kind of storage off the end of these railings to hold more',off=[]
      for(let n=20;n<=words.length;n++){set.call(f,words.slice(0,n));f.dispatchEvent(new Event('input',{bubbles:true}));await new Promise((r)=>requestAnimationFrame(r));if(f.scrollHeight!==m.scrollHeight||f.scrollTop!==m.scrollTop)off.push(n)}
      set.call(f,'');f.dispatchEvent(new Event('input',{bubbles:true}));return [f.clientWidth-m.clientWidth,off]`), [0, []])

    // what is typed and not sent is there again after shellBay closes and opens
    await put('half a thought')
    await sleep(800)
    await p.eval(`location.reload()`)
    await until('the box again', () => p.eval(`return !!document.querySelector('.composer textarea')`), 20000)
    await until('the draft back', async () => (await field()) === 'half a thought')
    await p.eval(`const t=document.querySelector('.composer textarea'),set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))`)

    // right-clicking the message box leaves it to the browser's own menu, which has the spelling suggestions
    assert.equal(await p.eval(`const el=document.querySelector('.composer textarea'),r=el.getBoundingClientRect(),e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+5,clientY:r.top+5});el.dispatchEvent(e);await new Promise((r)=>setTimeout(r,50));return [e.defaultPrevented,document.querySelectorAll('.file-menu').length].join()`), 'false,0')

    // its box is gone for a moment while it draws, which is not a question: the message still goes
    await send('blink once')
    await until('it sent all the same', () => got().includes('"blink once"'))
    assert.doesNotMatch(await page(), /is asking something/)
    await until('that answered', async () => /Done with blink once/.test(await page()))

    // a long output shows its beginning, and all of it when asked
    await send('long out')
    await until('its answer', async () => /All of them ran\./.test(await page()))
    await p.eval(`[...document.querySelectorAll('details.steps')].at(-1).open=true`)
    await until('the cut output', () => p.eval(`const o=[...document.querySelectorAll('details.steps')].at(-1).querySelector('.out-text');return !!o&&/line 1\\n/.test(o.innerText)&&!/line 3000/.test(o.innerText)`))
    await click('Show all of it', 'details.steps')
    await until('all of it', () => p.eval(`return /line 3000$/.test([...document.querySelectorAll('details.steps')].at(-1).querySelector('.out-text').innerText.trim())`))

    // when it stops because of an error, the chat says why

    await send('fail')
    await until('the error in the chat', async () => /Claude stopped because of an error\s*rate limit: You reached your limit\. It resets at 4pm/.test(await page()))
    await p.shot(path.join(shots, 'chat-error.png'))
    await send('again')
    await until('the error gone when it goes on', async () => /Done\W+with again/.test(await page()) && !/stopped because of an error/.test(await page()))
    assert.ok(!got().includes('never mind'), 'what was taken back was never sent')

    // a message that waits goes when the agent is done, also when another page is on screen and no terminal of it is open
    await send('a while')
    await until('it to work a while', () => got().includes('"a while"'))
    await send('after you leave')
    await until('that waiting', async () => /after you leave\s*Goes by itself when/.test(await page()))
    await click('Home')
    await until('another page', () => p.eval(`return !document.querySelector('.xterm') && !document.querySelector('.reading-view')`))
    await until('it sent while away', () => got().includes('"after you leave"'), 20_000)
    await p.eval(`[...document.querySelectorAll('.tab')].find(t=>/Cart fix/.test(t.innerText))?.click() ?? [...document.querySelectorAll('nav button, nav a')].find(b=>/Cart fix/.test(b.innerText)).click()`)
    await until('the chat back', async () => /after you leave/.test(await page()) && !/Goes by itself when/.test(await page())).catch(async (e) => { throw new Error(e.message + ' | ' + (await page()).slice(-600) + ' | tab: ' + await p.eval('return document.querySelector(".tab.on")?.innerText')) })

    // the tools it is connected to, in the side panel
    await p.eval(`if(!document.querySelector('.files'))document.querySelector('[aria-label="Files"]').click()`)
    // a file in the panel can be dragged into the message box, where it stands as a tag
    await until('a changed file', () => p.eval(`return !!document.querySelector('.files .file-row button.file[draggable=true]')`))
    const carried = await p.eval(`const b=document.querySelector('.files .file-row button.file[draggable=true]'),d=new DataTransfer();b.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:d}));const t=document.querySelector('.composer textarea');t.focus();window.dispatchEvent(new DragEvent('dragover',{dataTransfer:d,cancelable:true}));t.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));return d.getData('application/x-shellbay-file')`)
    assert.match(carried, /^[A-Z]:\\.+\\(notes\.md|cart\.ts)$/i, 'it carries where the file is')
    await until('its tag', async () => /^\[(md|ts) 1\] $/.test(await field()))
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))`)
    await until('the box empty again', async () => (await field()) === '')
    await until('the tools tab', () => p.eval(`return [...document.querySelectorAll('.files .views button')].some(b=>b.innerText==='Tools')`))
    await click('Tools', '.files .views')
    await until('its tools', async () => /claude\.ai Slack\s*Needs sign-in[\s\S]*notes\s*Connected/.test(await p.eval(`return document.querySelector('.files .connected-tools')?.innerText??''`)))
    // shellBay's own tools, in groups that can each be turned off for chats started after
    const own = () => p.eval(`return [...document.querySelectorAll('.own-tools li')].map(l=>l.querySelector('b').innerText+' '+(l.querySelector('[role=switch]').disabled?'saving':l.className)).join(', ')`)
    await until('its own tools', async () => (await own()) === 'Other chats on, To-do and wrap-up on, Terminals on, Browser on, Schedule on, Artifacts on')
    const flip = (name) => until(`Turn ${name}`, () => p.eval(`const b=document.querySelector('.own-tools [aria-label="Turn ${name}"]');if(!b||b.disabled)return false;b.click();return true`), 10_000)
      .catch(async (e) => { e.message += ` with ${await own()} in ${await p.eval(`return document.querySelector('.files')?.innerText.slice(0,200)??'no panel'`)}`; throw e })
    await flip('Terminals off')
    await until('Terminals off', async () => (await own()).includes('Terminals off'))
    assert.equal(fs.readFileSync(path.join(home, 'tools-off'), 'utf8').trim(), 'terminals', 'written down for the chats started after')
    await flip('Browser off')
    await until('the Browser tab setting off', () => fs.existsSync(path.join(home, 'browser-off')))
    await flip('Terminals on'); await flip('Browser on')
    await until('all on again', async () => !(await own()).includes(' off') && !fs.existsSync(path.join(home, 'tools-off')) && !fs.existsSync(path.join(home, 'browser-off')))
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
