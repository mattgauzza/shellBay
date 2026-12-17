// The chat view with a real agent: a page of it, a question, the mode, a file and a fork. Run by hand: it sends three small messages. TRUSTED is a folder the agent trusts.
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from '../app/drive.mjs'
const agent = process.argv[2] ?? 'claude', home = newHome(), shots = path.resolve('out/shots'), q = JSON.stringify
process.env.SHELLBAY_HISTORY = process.env.HIST ?? '1'
const app = await launch(home); let p
const look = (f) => p.shot(path.join(shots, `live-${agent}-${f}.png`)), part = (s) => p.eval(`return document.querySelector(${q(s)})?.innerText??''`)
const list = () => p.eval(`return [...document.querySelectorAll('.suggest [role=option]')].map(o=>o.innerText.replaceAll('\\n',' '))`)
const focus = () => p.eval(`const t=document.querySelector('.composer textarea');t.focus();t.select();document.execCommand('delete')`)
const step = async (name, f) => { try { console.log('OK ', name, (await f()) ?? '') } catch (e) { console.log('BAD', name, e.message.split('\n')[0]); await look('bad-' + name.replace(/\W+/g, '-')); console.log((await part('.chat')).slice(-900)) } }
const send = async (text) => { await focus(); await p.type(text); await sleep(700); if ((await list()).length && !text.startsWith('/')) await p.key('Escape'); await p.key('Enter') }
const answers = () => p.eval(`return document.querySelectorAll('[aria-label="Fork"]').length`)
try {
  p = await app.page(); await until('the window', async () => /Start a session/.test(await p.text()))
  await p.eval(`await bay.ask('create',{command:${q(agent === 'claude' ? 'claude --model haiku' : agent)},cwd:${q(process.env.TRUSTED)}})`)
  await until('it', () => p.eval(`return !!document.querySelector('[data-session]')`)); await p.eval(`document.querySelector('[data-session]').click()`); await sleep(9000)
  await p.eval(`[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Chat').click()`); await until('the box', () => p.eval(`return !!document.querySelector('.composer textarea:not(:disabled)')`))
  await step('commands', async () => { await focus(); await p.type('/'); await sleep(3000); await look('commands'); const n = (await list()).length; if (n < 20) throw new Error(`only ${n}`); return n })
  await step('mode', async () => (await list()).find((x) => /Permission/.test(x)))
  if (agent === 'codex') await step('skills', async () => { await focus(); await p.type('$'); await sleep(2500); await look('skills'); return (await list()).length })
  await step('page', async () => { await send(agent === 'claude' ? '/usage' : '/status'); await until('a page or print', async () => await part('.agent-page pre') || await part('.went pre'), 15_000); await sleep(2500); await look('page'); if (await part('.agent-page')) { await p.eval(`[...document.querySelectorAll('.agent-page button')].find(b=>b.innerText==='Close').click()`); await until('it closed', async () => !(await part('.agent-page'))); return 'page' } return 'printed' })
  await step('model', async () => { await send('/model'); await until('a question', async () => await part('.asks-you') || await part('.agent-page pre'), 15_000); await sleep(800); await look('model'); const t = await part('.asks-you') || await part('.agent-page'); await p.eval(`document.querySelector('.asks-you, .agent-page').focus()`); await p.eval(`const s=(await bay.ask('list').catch(()=>null));`).catch(() => {}); return t.slice(0, 500) })
  await step('model closed', async () => { const id = await p.eval(`return document.querySelector('[data-session]').dataset.session`); await p.eval(`bay.write?.(${q(id)},'\\x1b')`); await until('the box', () => p.eval(`return !document.querySelector('.asks-you, .agent-page')`), 8000) })
  await step('mode changes', async () => { const at = async () => { await p.eval(`document.querySelector('[aria-label="Add"]').click()`); await sleep(900); const m = (await list()).find((x) => /Permission/.test(x)); await p.key('Escape'); return m }; if (agent !== 'claude') return 'skipped'; const was = await at(); await p.eval(`document.querySelector('[aria-label="Add"]').click()`); await sleep(400); await p.eval(`[...document.querySelectorAll('.suggest [role=option]')].find(o=>/Permission/.test(o.innerText)).click()`); await sleep(400); await p.eval(`[...document.querySelectorAll('.suggest [role=option]')].find(o=>/^Plan/.test(o.innerText)).click()`); await sleep(2500); return `${was} -> ${await at()}` })
  await step('first answer', async () => { await send('The word is lantern. Use no tools. Reply only with ok.'); await until('it', async () => await answers() >= 1, 90_000) })
  await step('second answer', async () => { await sleep(2500); await send('Now the word is anchor. Use no tools. Reply only with ok.'); await until('it', async () => await answers() >= 2, 90_000) })
  await step('file', async () => { await focus(); await p.type('@pack'); await sleep(2000); await look('files'); const l = await list(); await focus(); return l.slice(0, 4) })
  await sleep(2500)
  await step('fork', async () => { await p.eval(`document.querySelector('[aria-label="Fork"]').click()`); await until('it', async () => /Fork:/.test(await p.text()), 30_000); await sleep(9000); await look('fork'); await p.eval(`[...document.querySelectorAll('.address button')].find(b=>b.innerText.trim()==='Chat')?.click()`); await sleep(1500); return (await part('.chat')).slice(-300) })
  await step('it knows the first word only', async () => { await send('Which word was it last? Use no tools. Reply with it in capitals.'); await until('it', async () => /LANTERN|ANCHOR/.test(await part('.chat')), 90_000); await look('fork-answer'); return /LANTERN/.test(await part('.chat')) && !/ANCHOR/.test(await part('.chat')) })
} catch (e) { console.log('STOPPED', e.message); if (p) await look('stopped') } finally { app.killTree(); await endKeeper(home); await until('its folder to be deleted, because it has read the chats of this PC', () => { try { fs.rmSync(home, { recursive: true, force: true }); return true } catch { return false } }, 60_000).catch((e) => console.log(e.message, home)) }
process.exit(0)
