import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, engines, launch, newHome, sleep, until } from './drive.mjs'

test('A chat with an engine streams its reply, holds or steers what is sent while it works, and shows its step', async () => {
  const home = newHome(), { claude, codex, log } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const page = () => p.eval(`const v=document.querySelector('.reading-view'),m=v?.querySelector('.composer .marks');return v?(m?v.innerText.replace(m.innerText,''):v.innerText):''`)
    const click = (label) => p.eval(`const b=[...document.querySelectorAll('.composer button')].find(b=>b.getAttribute('aria-label')===${q(label)});if(!b)throw new Error('no button '+${q(label)});b.click()`)
    const send = async (text) => {
      await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
      await p.key('Enter')
    }
    const told = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
    await until('the window', async () => /Start a session/.test(await p.text()))

    for (const [agent, command] of [['Claude', claude], ['Codex', codex]]) {
      const s = await p.eval(`return await bay.ask('create',{command:${q(command)},cwd:${q(home)}})`)
      await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
      await until(`the ${agent} chat`, () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`))

      // what it writes shows as it comes
      await send('hello')
      await until('its reply', async () => /Hello from the engine/.test(await page()))

      // a permission mode chosen in the chat is kept, so it comes back when the chat wakes
      {
        const [mode, kept] = agent === 'Claude' ? ['acceptEdits', / --permission-mode acceptEdits$/] : [':read-only', / --sandbox read-only$/]
        await p.eval(`await bay.set(${q(s.id)},{mode:${q(mode)}})`)
        const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find((x) => x.id === s.id)?.command ?? ''
        await until('the mode kept with the chat', () => kept.test(saved()), 10_000).catch(() => assert.fail(`${agent} kept ${saved()}`))
      }
      // a command after "!" runs here, shows what it printed, and goes to the agent with the next message
      if (agent === 'Claude') {
        await p.eval(`const t=document.querySelector('.composer textarea');t.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'!Write-Output shell-ok');t.dispatchEvent(new Event('input',{bubbles:true}))`)
        await until('shell mode', () => p.eval(`return !!document.querySelector('.composer.shell') && /! for shell mode/.test(document.querySelector('.composer').innerText)`))
        await p.key('Enter')
        await until('what it printed', () => p.eval(`const r=[...document.querySelectorAll('.reading-view .shell-run')].at(-1);return !!r && /Write-Output shell-ok/.test(r.innerText) && /\\nshell-ok/.test(r.innerText)`), 30_000)
        assert.doesNotMatch(told(), /shell-ok/, 'it waits for the next message')
        assert.equal(await p.eval(`return !!document.querySelector('.composer.shell')`), false, 'the box is back to a message')
        await send('fix that')
        await until('it went with the message', () => /<bash-input>Write-Output shell-ok<\/bash-input>\\n<bash-stdout>shell-ok<\/bash-stdout>\\n\\nfix that/.test(told()))
        await until('shown as a command and a message', async () => /fix that/.test(await page()) && !/bash-input/.test(await page()) && await p.eval(`return document.querySelectorAll('.reading-view .shell-run').length`) >= 1).catch(async () => assert.fail((await page()).slice(-600)))
      }

      // a quoted tag goes whole with one backspace here too
      if (agent === 'Claude') {
        const box = () => p.eval(`return document.querySelector('.composer textarea').value`)
        await p.eval(`const a=[...document.querySelectorAll('.reading-view article.agent')].at(-1),r=document.createRange();r.selectNodeContents(a.querySelector('p'));getSelection().removeAllRanges();getSelection().addRange(r)`)
        await until('the quote button', () => p.eval(`return !!document.querySelector('.quote-it')`))
        await p.eval(`[...document.querySelectorAll('.quote-it button')].find((b)=>b.innerText.trim()==='Quote').click()`)
        await until('the tag in the box', async () => (await box()) === '[quote 1] ')
        await p.eval(`const t=document.querySelector('.composer textarea');t.focus();t.setSelectionRange(10,10)`)
        await p.type('yes build that')
        for (let i = 0; i < 15; i++) await p.key('Backspace')
        assert.equal(await box(), '[quote 1]')
        await p.key('Backspace'); await new Promise((r) => setTimeout(r, 80))
        assert.equal(await box(), '', 'the whole tag goes with one backspace')
      }
      // a command it answers itself shows its answer here, as there is no terminal to look in
      if (agent === 'Claude') {
        await send('/review')
        await until('its answer to the command', async () => /There is nothing to review yet/.test(await page()), 15_000)
        assert.doesNotMatch(await page(), /is in the terminal/)
      }

      // while it works, both take a message at their next step
      await send('slow')
      await until('it working', () => p.eval(`return !!document.querySelector('.composer button[aria-label="Stop"]')`))
      await send('and this')
      await until('the message sent', async () => new RegExp(`Sent\\. ${agent} reads it at its next step\\.`).test(await page()))
      assert.ok(!/Goes by itself when/.test(await page()), 'nothing waits for the turn to end')
      if (agent === 'Claude') await until('it went to Claude in its turn', () => /SAID "and this"/.test(told()))
      else await until('it steered', () => /turn\/steer[^\n]*and this/.test(told()))
      await p.eval(`document.querySelector('.composer button[aria-label="Stop"]')?.click()`)
      await until('it stopped', () => p.eval(`return !document.querySelector('.composer button[aria-label="Stop"]')`))

      // the step it runs shows in the Working line
      await send('ask')
      const ask = await until('its question', async () => (await p.eval(`return (await bay.ask('attach',{id:${q(s.id)}})).engine`)).findLast((e) => e.k === 'ask'))
      await p.eval(`await bay.answer(${q(s.id)},${q(ask.ask)},'once')`)
      await until('the step', async () => /Running a command:\s*npm test/.test(await page()))
      await until('what it did so far', async () => /Ran 1 command so far/.test(await page()))
      await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), `engine-${agent.toLowerCase()}.png`))
      await until('the end of it', async () => /Tests pass/.test(await page()))
    }
  } finally { app.killTree(); await endKeeper(home) }
})

test('An engine asks with a card: it can be allowed, denied, or answered in another window', async () => {
  const home = newHome(), { claude, log } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const card = () => p.eval(`return document.querySelector('.approval')?.innerText ?? ''`)
    const send = async (text) => {
      await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
      await p.key('Enter')
    }
    const told = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
    await until('the window', async () => /Start a session/.test(await p.text()))
    const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
    await until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`))

    await send('ask')
    await until('the card', async () => /Claude asks to run a command[\s\S]*npm test/.test(await card()))
    assert.deepEqual(await p.eval(`return [...document.querySelectorAll('.approval button')].map(b=>b.innerText.replace(/\\s+/g,' ').trim())`), ['1 Allow', '2 Always allow', '3 Deny'])
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'engine-approval.png'))
    await p.eval(`[...document.querySelectorAll('.approval button')].find(b=>/Allow$/.test(b.innerText.trim())).click()`)
    await until('the card gone', async () => !(await card()))
    await until('the reply', async () => /Tests pass/.test(await p.text()))

    // answered elsewhere, as another window would
    await send('ask')
    await until('the card again', async () => /npm test/.test(await card()))
    const ask = (await p.eval(`return (await bay.ask('attach',{id:${q(s.id)}})).engine`)).findLast((e) => e.k === 'ask')
    await p.eval(`await bay.answer(${q(s.id)},${q(ask.ask)},'once')`)
    await until('the card gone again', async () => !(await card()))
    await until('that turn done', () => p.eval(`return !document.querySelector('.composer button[aria-label="Stop"]')`))

    // key 3 denies, but only from this chat: an empty field elsewhere in the window keeps its keys
    await send('ask')
    await until('a third card', async () => /npm test/.test(await card()))
    await p.eval(`const i=document.createElement('input');i.id='elsewhere';document.querySelector('nav, aside').appendChild(i);i.focus()`)
    await p.key('1')
    await new Promise((r) => setTimeout(r, 800))
    assert.ok(await card(), 'a key typed elsewhere does not answer it')
    await p.eval(`document.getElementById('elsewhere').remove()`)
    // its questions are answered by picking, or in its own words, or not at all
    const pickIn = (q, label) => p.eval(`[...document.querySelectorAll('.questions fieldset')].find(f=>f.querySelector('legend').innerText.includes(${JSON.stringify(q)})).querySelectorAll('[role=radio],[role=checkbox]').forEach(b=>{if(b.querySelector('b').innerText===${JSON.stringify(label)})b.click()})`)
    const sendAnswers = () => p.eval(`[...document.querySelectorAll('.questions button')].find(b=>b.innerText.trim()==='Send answers').click()`)
    await p.eval(`document.activeElement?.blur()`)
    await p.key('3')
    await until('it denied', () => /"behavior":"deny","message":"Denied in shellBay"/.test(told()))
    await until('no card', async () => !(await card()))
    await until('that turn over', () => p.eval(`return !document.querySelector('.composer button[aria-label="Stop"]')`))

    await send('question')
    await until('its questions', async () => /Claude asks you[\s\S]*Which colour do you prefer\?[\s\S]*Which sizes\?/.test(await card()))
    assert.equal(await p.eval(`return [...document.querySelectorAll('.questions button')].find(b=>b.innerText.trim()==='Send answers').disabled`), true, 'every question needs an answer first')
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'engine-questions.png'))
    await pickIn('colour', 'Blue'); await pickIn('sizes', 'Small'); await pickIn('sizes', 'Large')
    await sendAnswers()
    await until('its answer', async () => /You chose Blue and Small, Large\./.test(await p.text()))
    await until('that turn over too', () => p.eval(`return !document.querySelector('.composer button[aria-label="Stop"]')`))

    await send('question')
    await until('its questions again', async () => /Which colour/.test(await card()))
    await p.eval(`const i=[...document.querySelectorAll('.questions fieldset')][0].querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'Green');i.dispatchEvent(new Event('input',{bubbles:true}))`)
    await pickIn('sizes', 'Small')
    await sendAnswers()
    await until('its own words', async () => /You chose Green and Small\./.test(await p.text()))
    await until('that turn over again', () => p.eval(`return !document.querySelector('.composer button[aria-label="Stop"]')`))

    await send('question')
    await until('its questions a third time', async () => /Which colour/.test(await card()))
    await p.eval(`[...document.querySelectorAll('.questions button')].find(b=>b.innerText.trim()==='Skip').click()`)
    await until('skipped', async () => /You did not answer\./.test(await p.text()))
  } finally { app.killTree(); await endKeeper(home) }
})

test('An engine offers its own models, efforts and permission modes, and shows a choice once it takes it', async () => {
  const home = newHome(), { claude, codex, log } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const send = async (text) => {
      await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
      await p.key('Enter')
    }
    const told = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
    const button = (title) => `[...document.querySelectorAll('.composer footer button')].find(b=>b.title.startsWith(${q(title)}))`
    const menu = () => p.eval(`return [...document.querySelectorAll('.engine-menu [role=menuitemradio]')].map(b=>(b.getAttribute('aria-checked')==='true'?'* ':'')+b.querySelector('span').firstChild.textContent)`)
    const label = (title) => p.eval(`return ${button(title)}?.innerText.trim()??''`)
    // what the agents were sent, whatever order its keys are written in
    const sentTo = () => told().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    const pick = (name) => p.eval(`[...document.querySelectorAll('.engine-menu [role=menuitemradio]')].find(b=>b.querySelector('span').firstChild.textContent===${q(name)}).click()`)
    await until('the window', async () => /Start a session/.test(await p.text()))

    // Claude: it says its model when it starts work. Its modes come from its help
    const a = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`document.querySelector('[data-session=${q(a.id)}]').click()`)
    await until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`))
    await send('hello')
    await until('its model', async () => /^Default/.test(await label('Change the model')))
    await p.eval(`${button('Change the model')}.click()`)
    await until('the menu', async () => (await menu()).length)
    assert.deepEqual(await menu(), ['* Default', 'Sonnet', 'Low effort', 'High effort'])
    assert.ok(await p.eval(`const m=document.querySelector('.engine-menu');return getComputedStyle(m).overflowY==='auto'&&parseFloat(m.style.maxHeight)>0&&parseFloat(m.style.maxHeight)<=m.parentElement.getBoundingClientRect().top`), 'no taller than the room above it, so a long list scrolls instead of going off screen')
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'engine-models.png'))
    await pick('Sonnet')
    await until('it set', () => sentTo().some((m) => m.request?.subtype === 'set_model' && m.request.model === 'sonnet'))
    await until('the new label', async () => /^Sonnet/.test(await label('Change the model')))
    await p.eval(`${button('Change the model')}.click()`)
    await until('the menu again', async () => (await menu()).length)
    assert.deepEqual(await menu(), ['Default', '* Sonnet', 'Low effort'], 'only what this model offers')
    await p.key('Escape')
    await p.eval(`${button('Change what Claude')}.click()`)
    await until('its modes', async () => (await menu()).length)
    assert.deepEqual(await menu(), ['* Manual', 'Accept edits', 'Plan'])
    await p.key('Escape')
    // after "/" it offers what it takes as an engine, not what its terminal takes
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'/');t.dispatchEvent(new Event('input',{bubbles:true}));t.focus();t.setSelectionRange(1,1)`)
    await until('its commands', async () => (await p.eval(`return [...document.querySelectorAll('.suggest [role=option]')].map(o=>o.querySelector('b').innerText)`)).includes('/review'))
    const offered = await p.eval(`return [...document.querySelectorAll('.suggest [role=option]')].map(o=>o.querySelector('b').innerText)`)
    assert.ok(offered.includes('/compact') && !offered.includes('/model') && !offered.includes('/config'), offered.join())
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))`)

    // Codex takes a new model with its next turn
    const b = await p.eval(`return await bay.ask('create',{command:${q(codex)},cwd:${q(home)}})`)
    await p.eval(`document.querySelector('[data-session=${q(b.id)}]').click()`)
    await until('the Codex chat', async () => /^GPT Fake/.test(await label('Change the model')))
    await p.eval(`${button('Change the model')}.click()`)
    await until('its menu', async () => (await menu()).length)
    assert.deepEqual(await menu(), ['* GPT Fake', 'GPT Fake 2', 'Low effort', '* Medium effort'])
    await pick('GPT Fake 2')
    await until('the label', async () => /^GPT Fake 2/.test(await label('Change the model')))
    await send('hello')
    await until('it went with the turn', () => sentTo().some((m) => m.method === 'turn/start' && m.params?.model === 'gpt-fake-2'))
  } finally { app.killTree(); await endKeeper(home) }
})

test('A chat opens in its terminal and comes back, on the same chat', async () => {
  const home = newHome(), { claude } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const send = async (text) => {
      await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
      await p.key('Enter')
    }
    const click = (text) => p.eval(`const b=[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===${q(text)});if(!b)throw new Error('no button '+${q(text)});b.click()`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
    await until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`))
    await send('hello')
    await until('its reply', async () => /Hello from the engine/.test(await p.text()))

    assert.equal(await p.eval(`return [...document.querySelectorAll('.composer footer button')].some(b=>/terminal/i.test(b.innerText))`), false, 'the chat footer stays short')
    await until('the usage circle', () => p.eval(`return !!document.querySelector('.composer footer .limits, .composer footer [class*=limit]')`))
    // a narrow side panel keeps its tabs whole: they scroll, they do not run into each other
    await p.eval(`document.querySelector('aside.files').style.width='150px'`)
    await sleep(300)
    const tabs = await p.eval(`const v=document.querySelector('aside.files .views'),b=[...v.querySelectorAll('button[aria-pressed]')].map(x=>x.getBoundingClientRect());return {overlap:b.some((r,i)=>i&&r.left<b[i-1].right-0.5),cut:[...v.querySelectorAll('button[aria-pressed]')].some(x=>x.scrollWidth>x.clientWidth+1),scrolls:v.scrollWidth>v.clientWidth}`)
    assert.deepEqual(tabs, { overlap: false, cut: false, scrolls: true })
    // the chosen tab is whole in view, the last one too
    await p.eval(`const b=[...document.querySelectorAll('aside.files .views button[aria-pressed]')].at(-1);b.click()`)
    await sleep(400)
    await p.eval(`document.querySelector('aside.files').style.width='149px'`)
    await sleep(400)
    assert.equal(await p.eval(`const v=document.querySelector('aside.files .views'),b=v.querySelector('[aria-pressed=true]').getBoundingClientRect(),r=v.getBoundingClientRect();return b.left>=r.left-0.5&&b.right<=r.right+0.5`), true, 'the chosen tab is whole in view')
    await p.eval(`document.querySelector('aside.files').style.width=''`)
    await p.eval(`const b=[...document.querySelectorAll('aside.files button')].find(b=>b.innerText.trim()==='Open in terminal');if(!b)throw new Error('not in the side panel');b.click()`)
    await until('its terminal', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;if(!b)return false;let t='';for(let i=0;i<b.length;i++)t+=b.getLine(i)?.translateToString()??'';return /Pretend claude terminal/.test(t)`))
    assert.equal(await p.eval(`return !!document.querySelector('.composer textarea')`), false, 'no chat over it')

    await click('Back to chat')
    await until('the chat again', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`))
    await until('what was said before', async () => /hello/.test(await p.eval(`return document.querySelector('.reading-view')?.innerText??''`)))
    // the engine started again is heard, and what it asks shows
    await send('ask')
    await until('its card', async () => /npm test/.test(await p.eval(`return document.querySelector('.approval')?.innerText ?? ''`)))
    // an error ends the turn where it can be read
    await p.eval(`[...document.querySelectorAll('.approval button')].find(b=>/Allow$/.test(b.innerText.trim())).click()`)
    await until('the turn done', async () => /Tests pass/.test(await p.text()))
    await send('fail')
    await until('the error', async () => /Claude stopped because of an error\s*Usage limit reached/.test(await p.text()))
  } finally { app.killTree(); await endKeeper(home) }
})

test('Ideas: messages built in the side panel are sent, or queued to go when the agent is free, and kept until then', async () => {
  const home = newHome(), { claude, log } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    const said = (text) => told().split('\n').filter((l) => l.startsWith('SAID') && l.includes(text)).length
    await until('the window', async () => /Start a session/.test(await p.text()))
    const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
    await until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`))
    const button = (text, at = 'aside.files') => p.eval(`const b=[...document.querySelectorAll(${q(at + ' button')})].filter(b=>b.innerText.trim()===${q(text)}||b.ariaLabel===${q(text)}).at(-1);if(!b)throw new Error('no button '+${q(text)});b.click()`)
    const ideas = () => p.eval(`return [...document.querySelectorAll('.ideas textarea')].map(t=>t.value)`)
    const write = (i, text) => p.eval(`const t=document.querySelectorAll('.ideas textarea')[${i}];t.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}))`)
    const idea = (i, text) => p.eval(`const b=[...document.querySelectorAll('.ideas .idea')[${i}].querySelectorAll('button')].find(b=>b.innerText.trim()===${q(text)});if(!b)throw new Error('no '+${q(text)});b.click()`)

    await until('the Ideas tab', () => p.eval(`return [...document.querySelectorAll('aside.files .views button')].some(b=>/^Ideas/.test(b.innerText))`))
    await p.eval(`[...document.querySelectorAll('aside.files .views button')].find(b=>/^Ideas/.test(b.innerText)).click()`)
    await button('New idea')
    await write(0, 'send this now')
    await idea(0, 'Send')
    await until('it went', () => said('send this now') === 1)
    await until('and left the list', async () => (await ideas()).length === 0)

    // tags are drawn no bolder than they are typed, so the caret stays on the text
    await button('New idea'); await write(0, 'see [quote 1] here')
    await p.eval(`const i=document.querySelectorAll('.ideas .idea')[0];i.querySelector('.ed > pre').innerHTML='see <mark>[quote 1]</mark> here'`)
    assert.equal(await p.eval(`const i=document.querySelectorAll('.ideas .idea')[0];return getComputedStyle(i.querySelector('.ed > pre mark')).fontWeight===getComputedStyle(i.querySelector('textarea')).fontWeight`), true)
    // a quote goes to the box when the idea typed in last is not on screen
    await p.eval(`[...document.querySelectorAll('aside.files .views button')].find(b=>b.innerText.trim()==='Files').click()`)
    await until('the reply to be drawn', () => p.eval(`return [...document.querySelectorAll('.reading-view article.agent')].some(e=>/Hello from the engine/.test(e.innerText))`))
    await p.eval(`const t=[...document.querySelectorAll('.reading-view article.agent, .reading-view article.agent *')].filter(e=>/Hello from the engine/.test(e.innerText)).at(-1),r=document.createRange();r.selectNodeContents(t);getSelection().removeAllRanges();getSelection().addRange(r);document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));document.dispatchEvent(new Event('selectionchange'))`)
    await until('the quote button', () => p.eval(`return !![...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Quote')`))
    await p.eval(`[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Quote').click()`)
    await until('the quote in the box', () => p.eval(`return /\\[quote/.test(document.querySelector('.composer textarea').value)`))
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}))`)
    await p.eval(`[...document.querySelectorAll('aside.files .views button')].find(b=>/^Ideas/.test(b.innerText)).click()`)
    await until('the idea again', async () => (await ideas()).length === 1)
    await idea(0, 'Delete')

    // two lined up go one at a time, in order, when the agent is free
    await button('New idea'); await write(0, 'first in line')
    await button('New idea'); await write(1, 'second in line')
    await until('the count on the tab', () => p.eval(`return [...document.querySelectorAll('aside.files .views button')].some(b=>b.innerText.trim()==='Ideas 2')`))
    await idea(1, 'Queue')
    await idea(0, 'Queue')
    await until('both went', () => said('first in line') === 1 && said('second in line') === 1, 20_000)
    const order = told().split('\n').filter((l) => /in line/.test(l) && l.startsWith('SAID'))
    assert.match(order[0], /second in line/, 'the one queued first goes first')
    assert.deepEqual(await ideas(), [])

    // what is not sent yet is kept
    await button('New idea'); await write(0, 'keep me for later')
    await sleep(700)
    await p.eval(`location.reload()`)
    await until('the chat again', () => p.eval(`return !!document.querySelector('[data-session=${q(s.id)}]')`))
    await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
    await until('the Ideas tab again', () => p.eval(`return [...document.querySelectorAll('aside.files .views button')].some(b=>b.innerText.trim()==='Ideas 1')`))
    await p.eval(`[...document.querySelectorAll('aside.files .views button')].find(b=>/^Ideas/.test(b.innerText)).click()`)
    await until('it kept', async () => (await ideas())[0] === 'keep me for later')
    assert.equal(said('keep me for later'), 0)
  } finally { app.killTree(); await endKeeper(home) }
})


test('Switch project from the composer and resume the same chat', async () => {
  const home = newHome(), { codex, claude, log } = engines(home), dest = path.join(home, 'target-project')
  fs.mkdirSync(dest)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('create',{command:'ping -n 60 127.0.0.1',cwd:${q(dest)}})`)
    for (const command of [codex, claude]) {
      const s = await p.eval(`return await bay.ask('create',{command:${q(command)},cwd:${q(home)}})`)
      await until('the session', () => p.eval(`return !!document.querySelector('[data-session=${q(s.id)}]')`))
      await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
      await until('composer', () => p.eval("return !!document.querySelector('.composer textarea:not([disabled])')"))
      await p.eval(`await bay.ask('say',{id:${q(s.id)},text:'hello'})`)
      await until('reply', async () => /Hello from the engine/.test(await p.text()))
      const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find(x => x.id === s.id)
      await until('chat saved', () => saved()?.started && saved().chatId)
      const chat = saved().chatId
      await p.eval(`document.querySelector('.composer button[title^="Switch project"]').click()`)
      await until('search focused', () => p.eval("return document.activeElement.id==='folder'"))
      await p.eval("document.execCommand('insertText', false, 'target-proj')")
      await until('one match', () => p.eval("return document.querySelectorAll('#projects li:not(.new)').length===1 && document.querySelector('#projects b')?.innerText==='target-project'"))
      await p.key('Enter')
      await until('new folder', () => saved()?.cwd === dest)
      assert.equal(saved().chatId, chat)
      await until('resumed', () => fs.readFileSync(log, 'utf8').split('\n').some(l => l.includes(chat) && (command === codex ? l.includes('thread/resume') && JSON.parse(l).params.cwd === dest : l.includes('--resume'))))
      await until('ready in destination', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])') && document.querySelector('.composer button[title^="Switch project"]')?.innerText==='target-project'`))
      await p.eval("document.querySelector('.composer textarea').focus();document.execCommand('insertText',false,'slow')")
      await p.key('Enter')
      await until('work in new folder', async () => /Working on it/.test(await p.text()))
      const error = await p.eval(`try { await bay.ask('switch-project',{id:${q(s.id)},cwd:${q(home)}}) } catch(e) { return e.message }`)
      assert.match(error, /idle/)
      assert.equal(saved().cwd, dest)
    }
  } finally { app.killTree(); await endKeeper(home) }
})
