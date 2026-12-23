import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { EXE, endKeeper, engines, launch, newHome, until } from './drive.mjs'

test('A Codex chat sends a Claude chat a message with shellBay\'s tools: it arrives, and the list joins the two', async () => {
  const home = newHome(), { claude, codex, log } = engines(home)
  let app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    const a = await p.eval(`return await bay.ask('create',{command:${q(codex)},cwd:${q(home)}})`)
    const b = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    await until('both to start', () => /app-server/.test(told()) && /--input-format/.test(told()))
    await p.eval(`await bay.ask('rename',{id:${q(b.id)},title:'Painter'})`)
    await until('a chat id for each', () => p.eval(`return document.querySelectorAll('[data-chat]').length >= 2`))

    const tools = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: a.id }, stdio: ['pipe', 'pipe', 'inherit'] }), got = new Map()
    readline.createInterface({ input: tools.stdout }).on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
    tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { to: 'Painter', message: 'Read the FOR CODEX part of LOOP.md' } } }) + '\n')
    await until('it sent', () => got.has(1))
    assert.equal(got.get(1).result.isError, false, got.get(1).result.content[0].text)
    // a new chat whose first message came from another chat is named by what it was asked, without what shellBay put around it
    const c = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await until('the new one to start', () => told().split('--input-format').length > 2)
    tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'send_message', arguments: { to: c.id, message: 'Check the stroke order in paint.ts' } } }) + '\n')
    await until('that sent', () => got.has(2))
    const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find((x) => x.id === c.id) ?? {}
    await until('it named by what it was asked', () => saved().title === 'Check the stroke order in paint.ts', 10_000).catch(() => assert.fail(`named ${JSON.stringify(saved().title)}, asked ${JSON.stringify(saved().asked)}`))
    assert.equal(saved().asked, 'Check the stroke order in paint.ts')
    await p.eval(`await bay.ask('close',{id:${q(c.id)}})`).catch(() => {})
    tools.kill()

    await until('it arrived', () => /FOR CODEX part of LOOP\.md/.test(told()))
    await until('the two joined in the list', () => p.eval(`return document.querySelectorAll('.links path').length`).then((n) => n === 1))

    // a window opened while the two still talk draws the line as its list first appears
    app.killTree()
    app = await launch(home)
    const again = await app.page()
    await until('the list again', async () => /Painter/.test(await again.text()))
    assert.doesNotMatch(await again.text(), /ran into a problem/)
    await until('the two joined again', () => again.eval(`return document.querySelectorAll('.links path').length`).then((n) => n === 1))
  } finally { app.killTree(); await endKeeper(home) }
})

test('Chats that message each other form one group: one can send to all of it, leave it or remove another, and it waits for Matt after too many messages', async () => {
  const home = newHome(), { claude, log } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    const make = async (title) => { const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`); await p.eval(`await bay.ask('rename',{id:${q(s.id)},title:${q(title)}})`); return s }
    const [a, b, c] = [await make('Alpha'), await make('Beta'), await make('Gamma')]
    await until('all three to start', () => told().split('--input-format').length > 3)
    // one of shellBay's tools, used by one chat
    const use = (who, name, args) => new Promise((done, fail) => {
      const tools = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: who.id }, stdio: ['pipe', 'pipe', 'inherit'] })
      readline.createInterface({ input: tools.stdout }).on('line', (l) => { const m = JSON.parse(l); tools.kill(); done(m.result) })
      tools.on('error', fail)
      tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n')
    })
    const saved = () => Object.fromEntries(JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.map((s) => [s.title, s]))
    const said = (text) => told().split('\n').filter((l) => l.startsWith('SAID') && l.includes(text)).length

    // it forms by itself
    assert.equal((await use(a, 'send_message', { to: 'Beta', message: 'Start on the brushes' })).isError, false)
    assert.equal((await use(c, 'send_message', { to: 'Alpha', message: 'I can take the canvas' })).isError, false)
    await until('the three in one group', () => { const s = saved(); return !!s.Alpha.group && s.Alpha.group === s.Beta.group && s.Beta.group === s.Gamma.group }, 10_000)
      .catch(() => assert.fail('groups ' + JSON.stringify(Object.values(saved()).map((s) => [s.title, s.group]))))

    // one message to everyone else in it
    const all = await use(b, 'send_message', { to: 'group', message: 'Brushes done, everyone' })
    assert.equal(all.isError, false, all.content[0].text)
    await until('both others got it', () => said('Brushes done, everyone') === 2)
    assert.match(told(), /Message from \\"Beta\\" to the group/)

    // the list shows them as one
    await until('one line for the group', () => p.eval(`return document.querySelectorAll('.links path').length`).then((n) => n === 1))
    await until('each row says so', () => p.eval(`return document.querySelectorAll('.talk').length`).then((n) => n === 3))
    assert.match(await p.text(), /In a group with/)

    // leaving, and removing another
    assert.equal((await use(b, 'leave_group', {})).isError, false)
    await until('Beta out', () => !saved().Beta.group && !!saved().Alpha.group)
    assert.equal((await use(a, 'remove_from_group', { name: 'Beta' })).isError, true, 'one not in the group cannot be removed')
    assert.equal((await use(a, 'remove_from_group', { name: 'Gamma' })).isError, false)
    await until('the group ended with one left', () => !saved().Alpha.group && !saved().Gamma.group)
    await until('Gamma told who removed it', () => /Alpha.{0,40}removed this chat from the group/.test(told()))
    assert.equal((await use(a, 'send_message', { to: 'group', message: 'anyone?' })).isError, true, 'no group, nothing to send to')

    // one that left a group starts a new one of its own, not the one it left
    const d = await make('Delta')
    await until('Delta to start', () => told().split('--input-format').length > 4)
    await use(b, 'send_message', { to: 'Gamma', message: 'pair up' })
    await use(a, 'send_message', { to: 'Gamma', message: 'me too' })
    await until('the three again', () => !!saved().Beta.group && saved().Alpha.group === saved().Beta.group)
    await use(b, 'leave_group', {})
    await use(b, 'send_message', { to: 'Delta', message: 'just us' })
    await until('Beta with Delta', () => !!saved().Delta.group && saved().Delta.group === saved().Beta.group)
    assert.notEqual(saved().Delta.group, saved().Alpha.group, 'Delta is not pulled into the group Beta left')
    // and a closed chat is out of its group
    await p.eval(`await bay.ask('close',{id:${q(d.id)}})`)
    await until('Delta out once closed', () => !saved().Delta.group && !saved().Beta.group)
    await use(a, 'leave_group', {})
    await until('all apart', () => !saved().Alpha.group && !saved().Gamma.group)

    // too many messages without Matt, and the next ones wait for him
    assert.deepEqual(await p.eval(`return await bay.ask('group-limit',{})`), { limit: 10 })
    await p.eval(`[...document.querySelectorAll('body button')].find(b=>!b.closest('[hidden]')&&(b.innerText.trim()==='Settings'||b.ariaLabel==='Settings')).click()`)
    const limit = `document.querySelector('.settings:not([hidden]) select[aria-label="Let a group of chats talk on its own"]')`
    await until('the group setting', () => p.eval(`return ${limit}?.value === '10'`))
    await p.eval(`const s=${limit};Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'5');s.dispatchEvent(new Event('change',{bubbles:true}))`)
    await until('it kept', () => p.eval(`return (await bay.ask('group-limit',{})).limit`).then((n) => n === 5))
    await p.eval(`await bay.ask('group-limit',{limit:2})`)
    await use(a, 'send_message', { to: 'Beta', message: 'one' })
    await use(b, 'send_message', { to: 'Alpha', message: 'two' })
    const third = await use(a, 'send_message', { to: 'Beta', message: 'three, held' })
    assert.equal(third.isError, false)
    assert.match(third.content[0].text, /Held/, JSON.stringify(saved().Beta.held) + ' ' + told().split('\n').filter((l) => l.startsWith('SAID')).slice(-4).join(' | '))
    await until('kept for Beta', () => saved().Beta.held?.length === 1)
    assert.equal(said('three, held'), 0, told().split(/\r?\n/).filter((l) => /three|ARGS|PID/.test(l)).map((l) => l.slice(0, 160)).join('\n') + '\nheld ' + JSON.stringify(Object.values(saved()).map((s) => [s.title, s.status, s.held?.length])))
    await p.eval(`await bay.say(${q(a.id)},'keep going')`)
    await until('it went once Matt wrote', () => said('three, held') === 1)
    // the keeper saves a moment after it changes
    await until('nothing held any more', () => (saved().Beta.held?.length ?? 0) === 0)
  } finally { app.killTree(); await endKeeper(home) }
})

test('An agent opens a terminal in shellBay without asking, and reads what it printed', async () => {
  const home = newHome(), { claude, log } = engines(home)
  const app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    const a = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`await bay.ask('rename',{id:${q(a.id)},title:'Alpha'})`)
    await until('it to start', () => /--input-format/.test(told()))
    const use = (name, args) => new Promise((done, fail) => {
      const tools = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: a.id }, stdio: ['pipe', 'pipe', 'inherit'] })
      readline.createInterface({ input: tools.stdout }).on('line', (l) => { tools.kill(); done(JSON.parse(l).result) })
      tools.on('error', fail)
      tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n')
    })
    const opened = await use('open_terminal', { command: `node -e "console.log('server on 4173');setInterval(()=>{},1000)"`, name: 'Preview' })
    assert.equal(opened.isError, false, opened.content[0].text)
    const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find((s) => s.title === 'Preview')
    await until('it in the list, opened by the chat', async () => saved()?.open && saved().openedBy === a.id && /Opened by Alpha/.test(await p.text()))
    assert.equal(saved().cwd.toLowerCase(), home.toLowerCase(), 'in the chat\'s folder')
    // and the agent reads it
    let read
    await until('what it printed', async () => { read = await use('read_terminal', { name: 'Preview' }); return /server on 4173/.test(read.content[0].text) }, 20_000)
    assert.equal(read.isError, false)
    assert.equal((await use('read_terminal', { name: 'Nope' })).isError, true, 'one that is not there')
    // the chat that opened it shows it in its side panel
    await p.eval(`document.querySelector('[data-session=${q(a.id)}]').click()`)
    await until('a tab for it', () => p.eval(`return [...document.querySelectorAll('aside.files .views button')].some(b=>b.innerText.trim()==='Preview')`))
    await p.eval(`[...document.querySelectorAll('aside.files .views button')].find(b=>b.innerText.trim()==='Preview').click()`)
    await until('what it prints there', () => p.eval(`return /server on 4173/.test(document.querySelector('aside.files .peek')?.innerText ?? '')`), 15_000)
    assert.equal(await p.eval(`return [...document.querySelectorAll('aside.files .peek button')].map(b=>b.innerText.trim()).join(',')`), 'Open,Close')
    // a chat is not a terminal it can read
    assert.equal((await use('read_terminal', { name: 'Alpha' })).isError, true)
  } finally { app.killTree(); await endKeeper(home) }
})

test('An agent reads and searches other chats, gives a recap that becomes the chat\'s line, and can offer a new chat', async () => {
  const home = newHome(), { claude, log } = engines(home)
  // these read shellBay's history, which the other tests go without
  const was = { ...process.env }
  // only this test's chats, none of the PC's own
  Object.assign(process.env, { SHELLBAY_HISTORY: '1', CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })
  const app = await launch(home)
  for (const k of ['SHELLBAY_HISTORY', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME']) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    const a = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`await bay.ask('rename',{id:${q(a.id)},title:'Alpha'})`)
    const b = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`await bay.ask('rename',{id:${q(b.id)},title:'Beta'})`)
    await until('both to start', () => (told().match(/--input-format/g) ?? []).length >= 2)
    // Beta's chat as Claude keeps it: the stand-in engine writes none
    const sessions = () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions
    await until('Beta to have a chat', () => sessions().find((s) => s.id === b.id)?.chatId)
    const chat = sessions().find((s) => s.id === b.id).chatId, dir = path.join(home, 'c', 'projects', 'here')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${chat}.jsonl`), [
      { type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), cwd: home, sessionId: chat, message: { role: 'user', content: 'hello from matt' } },
      { type: 'assistant', uuid: 'a1', timestamp: new Date().toISOString(), cwd: home, sessionId: chat, message: { role: 'assistant', content: [{ type: 'text', text: 'Hello from the engine.' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n')
    // the history reads a chat again when a turn of it ends
    await p.eval(`await bay.say(${q(b.id)},'go on')`)
    const use = (name, args) => new Promise((done, fail) => {
      const tools = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: a.id }, stdio: ['pipe', 'pipe', 'inherit'] })
      readline.createInterface({ input: tools.stdout }).on('line', (l) => { tools.kill(); done(JSON.parse(l).result) })
      tools.on('error', fail)
      tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n')
    })
    // what another chat has been saying
    let read
    await until('what Beta said', async () => { read = await use('read_chat', { name: 'Beta' }); return /Hello from the engine/.test(read.content[0].text) && /hello from matt/.test(read.content[0].text) }, 20_000)
    assert.equal((await use('read_chat', { name: 'Nobody' })).isError, true)
    // and past chats, by their words
    let found
    await until('Beta found by its words', async () => { found = await use('search_chats', { query: 'hello from matt' }); return /Beta/.test(found.content[0].text) }, 30_000)
    // a recap is the chat's line in the list
    const recap = await use('wrap_up', { recap: 'The poster has the new command. Nothing else is pending.' })
    assert.equal(recap.isError, false, recap.content[0].text)
    const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find((s) => s.id === a.id)
    await until('the recap as its line', () => saved()?.note === 'The poster has the new command. Nothing else is pending.')
    // an offer is for Matt to take or leave
    const offer = await use('offer_chat', { title: 'Tab bar arrows', prompt: 'Make the tab bar scroll with arrows.' })
    assert.equal(offer.isError, false, offer.content[0].text)
    assert.match(offer.content[0].text, /offered/i)
  } finally { app.killTree(); await endKeeper(home) }
})

