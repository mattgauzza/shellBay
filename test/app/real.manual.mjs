// A check by hand through the real app with the real Claude and Codex: SHELLBAY_ENGINE=1 node test/app/real.manual.mjs
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const home = newHome(), work = path.join(home, 'work'), shots = path.join(import.meta.dirname, '../../out/shots')
fs.mkdirSync(work)
const app = await launch(home), q = JSON.stringify, results = []
const only = process.env.ONLY, failed = []
const step = async (name, f) => { if (only && !name.includes(only)) return; try { await f(); results.push(`PASS ${name}`) } catch (e) { results.push(`FAIL ${name}: ${e.message.slice(0, 300)}`); failed.push(name) } console.log(results.at(-1)) }
try {
  const p = await app.page()
  const send = async (text) => {
    await p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
    await p.key('Enter')
  }
  const click = (text) => p.eval(`const b=[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===${q(text)});if(!b)throw new Error('no button '+${q(text)});b.click()`)
  const card = () => p.eval(`return document.querySelector('.approval')?.innerText ?? ''`)
  const idle = (ms = 180000) => until('the turn to end', () => p.eval(`return !!document.querySelector('.composer textarea') && !document.querySelector('.composer button[aria-label="Stop"]') && !document.querySelector('.approval')`), ms)
  const open = async (command) => {
    const s = await p.eval(`return await bay.ask('create',{command:${q(command)},cwd:${q(work)}})`)
    await p.eval(`document.querySelector('[data-session=${q(s.id)}]').click()`)
    await until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`), 60000)
    return s
  }
  await until('the window', async () => /Start a session/.test(await p.text()), 60000)

  const c = await open('claude')
  const state = async (tag) => { await p.shot(path.join(shots, `real-${tag}.png`)); console.log(tag, JSON.stringify(await p.eval(`const s=(await bay.ask('sessions'))?.find?.(x=>x.id===${q(c.id)});return s?{status:s.status,note:s.note,engine:s.engine,chatId:s.chatId}:null`).catch((e) => e.message)), JSON.stringify((await p.eval(`return (await bay.ask('attach',{id:${q(c.id)}})).engine.slice(-6)`).catch((e) => e.message)))?.slice(0, 900)) }
  if (only === 'terminal') { await send('Reply with just the word hello.'); await idle() }
  await step('Claude asks before writing a file, and Allow lets it', async () => {
    await p.eval(`await bay.set(${q(c.id)},{mode:'manual'})`)
    await send('Use the Write tool to create a file named note.txt in the current folder containing the word hi. Do nothing else.')
    await until('its card', async () => /asks to edit a file/.test(await card()), 180000)
    await p.shot(path.join(shots, 'real-claude-approval.png'))
    await p.eval(`[...document.querySelectorAll('.approval button')].find(b=>/Allow$/.test(b.innerText.trim())).click()`)
    await idle()
    if (!fs.existsSync(path.join(work, 'note.txt'))) throw new Error('no note.txt')
  })
  await step('Claude asks a question with a card, and the pick reaches it', async () => {
    await send('Use the AskUserQuestion tool to ask me one question: which colour do I prefer, with options Red and Blue. Then reply with just the colour I chose.')
    await until('its questions', async () => /asks you[\s\S]*colour/i.test(await card()), 180000)
    await p.shot(path.join(shots, 'real-claude-question.png'))
    await p.eval(`[...document.querySelectorAll('.questions [role=radio]')].find(b=>b.querySelector('b').innerText==='Blue').click()`)
    await until('its reply', async () => /You answered[\s\S]*Blue[\s\S]*^Blue/m.test(await p.eval(`return document.querySelector('.reading-view')?.innerText ?? ''`)), 180000).catch(() => {})
    await idle()
    const said = await p.eval(`return document.querySelector('.reading-view')?.innerText ?? ''`)
    if (!/You answered[\s\S]*Blue[\s\S]*^Blue/m.test(said)) throw new Error('no answer and reply: ' + said.slice(-300))
  })
  await step('The chat opens in its terminal and comes back with what was said', async () => {
    await click('Open in terminal')
    await until('its terminal', () => p.eval(`const b=window.shellbayTerminal?.buffer.active;if(!b)return false;let t='';for(let i=0;i<b.length;i++)t+=b.getLine(i)?.translateToString()??'';return t.trim().length>40`), 60000)
    await new Promise((r) => setTimeout(r, 4000))
    await p.shot(path.join(shots, 'real-claude-terminal.png'))
    await click('Back to chat')
    await until('the chat again', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`), 60000)
    await until('what was said before', async () => /note\.txt|hello/.test(await p.eval(`return document.querySelector('.reading-view')?.innerText??''`)), 30000)
    await state('before-again')
    await send('Reply with just the word again.')
    await new Promise((r) => setTimeout(r, 20000)); await state('after-again')
    await until('its reply', async () => /^again\b/im.test(await p.eval(`return document.querySelector('.reading-view')?.innerText??''`)), 180000)
    await idle()
    await p.shot(path.join(shots, 'real-claude-back.png'))
  })

  await open('codex')
  await step('Codex asks before changing the folder, and Allow lets it', async () => {
    await send('Create a file named codex.txt in the current folder containing the word hi. Do nothing else.')
    await until('its card', async () => /asks to (run a command|edit a file)/.test(await card()), 240000)
    await p.shot(path.join(shots, 'real-codex-approval.png'))
    await p.eval(`[...document.querySelectorAll('.approval button')].find(b=>/Allow$/.test(b.innerText.trim())).click()`)
    await until('codex.txt', () => fs.existsSync(path.join(work, 'codex.txt')), 240000)
    await idle(240000)
    await p.shot(path.join(shots, 'real-codex-done.png'))
  })
} finally {
  console.log('\n' + results.join('\n'))
  app.killTree(); await endKeeper(home)
  process.exit(0)
}
