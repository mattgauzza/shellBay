import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { EXE, endKeeper, engines, launch, newHome, sleep, until } from './drive.mjs'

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
    await p.eval(`await bay.ask('beta',{feature:'aal',on:true})`)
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

    const observed = () => p.eval(`return (await bay.ask('aal-shadow',{id:${q(a.id)}})).today?.count`)
    await until('two direct deliveries and two group recipients', async () => await observed() === 4, 30000)

    const totals = await p.eval(`return (await bay.ask('aal-shadow',{id:${q(a.id)}})).today`)
    assert.equal(totals.group_letters, 2)
    assert.ok(totals.group_tokens > 0 && totals.group_tokens < totals.original)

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
    // Include the notice to Gamma, which is also sent as a letter.
    await until('held message still excluded', async () => await observed() === 10)
    assert.equal(said('three, held'), 0, told().split(/\r?\n/).filter((l) => /three|ARGS|PID/.test(l)).map((l) => l.slice(0, 160)).join('\n') + '\nheld ' + JSON.stringify(Object.values(saved()).map((s) => [s.title, s.status, s.held?.length])))
    await p.eval(`await bay.say(${q(a.id)},'keep going')`)
    await until('it went once Matt wrote', () => said('three, held') === 1)
    await until('released message counted once', async () => await observed() === 11)
    // the keeper saves a moment after it changes
    await until('nothing held any more', () => (saved().Beta.held?.length ?? 0) === 0)
  } finally { app.killTree(); await endKeeper(home) }
})

test('An agent that runs commands without asking opens a terminal in shellBay without asking too, and reads what it printed', async () => {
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
    await p.eval(`await bay.ask('set',{id:${q(a.id)},mode:'auto'})`)
    await until('the mode', async () => { const r = await use('open_terminal', { command: '' }); return /Say what the terminal runs/.test(r.content[0].text) })
    await sleep(500)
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


test('AAL is off until the person turns it on in the beta program, and turning it off stops it', async () => {
  const home = newHome(), { claude, log } = engines(home), app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    const make = async (title) => { const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`); await p.eval(`await bay.ask('rename',{id:${q(s.id)},title:${q(title)}})`); return s }
    const a = await make('Alpha'), b = await make('Beta')
    const told = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    await until('both engines', () => told().split('--input-format').length > 2)
    /** Sends a message and gives what the other chat was given. */
    const send = async (message) => {
      const tools = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: a.id }, stdio: ['pipe', 'pipe', 'inherit'] })
      const r = await new Promise((done, fail) => {
        readline.createInterface({ input: tools.stdout }).on('line', (l) => { tools.kill(); done(JSON.parse(l).result) }); tools.on('error', fail)
        tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { to: b.id, message } } }) + '\n')
      })
      assert.equal(r.isError, false, r.content[0].text)
      return JSON.parse((await until(message, () => told().split('\n').find((l) => l.startsWith('SAID ') && l.includes(message)))).slice(5))
    }
    const whole = /\[To answer, use shellBay's send_message tool with to: "Alpha"\.\]$/, short = /\[send_message to sender by name\]$/
    const report = () => p.eval(`return await bay.ask('aal-shadow',{id:${q(b.id)}})`)
    await p.eval("await bay.ask('group-limit',{limit:0})")
    // words that look like an AAL code are only words
    for (const m of ['Note one', 'Note two', 'See §A1 of the contract']) assert.match(await send(m), whole, m)
    assert.equal((await report()).beta, false)
    assert.equal((await report()).today, null, 'nothing is counted')
    await p.eval(`document.querySelector('[data-session=${q(b.id)}]').click()`)
    await until('the Usage tab', () => p.eval(`const u = [...document.querySelectorAll('aside.files .views button')].find((b) => b.innerText.trim() === 'Usage'); u?.click(); return !!u`))
    await until('the usage', async () => /This session on this PC/.test(await p.text()))
    await sleep(500)
    assert.equal(await p.eval(`return !!document.querySelector('.aal-shadow')`), false, 'no AAL in Usage')
    // joining
    const box = `[...document.querySelectorAll('.settings:not([hidden]) .option')].find((o) => o.innerText.includes('Adaptive Agent Language'))?.querySelector('input')`
    const settings = () => p.eval(`[...document.querySelectorAll('body button')].find(b=>!b.closest('[hidden]')&&(b.innerText.trim()==='Settings'||b.ariaLabel==='Settings')).click()`)
    const on = () => { try { return fs.readFileSync(path.join(home, 'beta'), 'utf8').split('\n').includes('aal') } catch { return false } }
    await settings()
    await until('the switch, off', () => p.eval(`const i = ${box}; return !!i && !i.disabled && !i.checked`))
    await p.eval(`${box}.closest('section').scrollIntoView({ block: 'center' })`)
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'beta-program.png'))
    await p.eval(`${box}.click()`)
    await until('joined', async () => on() && await p.eval(`return ${box}.checked`))
    // whole until what counts the tokens has loaded, and the first one always
    let n = 0
    await until('a shorter one', async () => { const got = await send(`Shorter ${++n}.`); assert.ok(whole.test(got) || short.test(got), got); return short.test(got) })
    assert.ok(n > 1, 'the first one is whole')
    await p.eval(`document.querySelector('[data-session=${q(b.id)}]').click()`)
    await until('AAL in Usage', () => p.eval(`return !!document.querySelector('.aal-shadow')`))
    // leaving
    await settings()
    await until('the switch, on', () => p.eval(`return !!${box}?.checked`))
    await p.eval(`${box}.click()`)
    await until('left', () => !on())
    for (const m of ['Note six', 'Note seven']) assert.match(await send(m), whole, m)
  } finally { app.killTree(); await endKeeper(home) }
})

test('AAL verifies shadow and live messages, learns labels, and never stores the text', async () => {
  const home = newHome(), { claude, codex, log } = engines(home), app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('beta',{feature:'aal',on:true})`)
    const make = async title => {
      const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
      await p.eval(`await bay.ask('rename',{id:${q(s.id)},title:${q(title)}})`)
      return s
    }
    const sender = await make('Private sender'), receiver = await make('Private receiver')
    await until('both engines', () => fs.existsSync(log) && fs.readFileSync(log, 'utf8').split('--input-format').length > 2)
    const use = (who, name, args) => new Promise((done, fail) => {
      const tools = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: who.id }, stdio: ['pipe', 'pipe', 'inherit'] })
      readline.createInterface({ input: tools.stdout }).on('line', (l) => { const m = JSON.parse(l); tools.kill(); done(m.result) })
      tools.on('error', fail)
      tools.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: { name, arguments: args } }) + '\n')
    })

    const send = async message => {
      assert.equal((await use(sender, 'send_message', { to: receiver.id, message })).isError, false)
      const expected = `[Message from "Private sender", a Claude chat in shellBay, working in ${home}]\n\n${message}\n\n[To answer, use shellBay's send_message tool with to: "Private sender".]`
      await until('original message delivered', () => fs.readFileSync(log, 'utf8').includes('SAID ' + JSON.stringify(expected)))
    }
    const report = () => p.eval(`return await bay.ask('aal-shadow',{id:${q(receiver.id)}})`)
    assert.equal((await report()).live, true)
    await p.eval(`await bay.ask('aal-shadow',{id:${q(receiver.id)}, live:false})`)
    // Leave room for pause/resume and live checks.
    await p.eval("await bay.ask('group-limit',{limit:20})")
    for (const message of ['Private body one', 'Private body two', 'Check canvas size', 'Compare revision 138',
      'Review the shadows', 'Check colour separation', 'Compare brush texture', 'Verify fruit highlights',
      'Confirm ribbon detail', 'Report any regressions']) await send(message)
    await until('ten observations', async () => (await report()).today?.count === 10, 30000)
    const {today, windows} = await report()
    assert.equal(today.shorter, 9)
    assert.equal(today.delivered, 0)
    assert.equal(today.failures, 0)
    assert.equal(windows.length, 2)
    console.log('AAL test deliveries', today.count, 'original', today.original, 'simulated', today.proposed)
    assert.ok(today.original > today.proposed)
    assert.ok(windows.some(w => w.name === 'five_hour' && w.last === 29))
    assert.ok(windows.some(w => w.name === 'seven_day' && w.last === 12))
    await p.eval(`document.querySelector('[data-session=${q(receiver.id)}]').click()`)
    await until('the Usage tab', () => p.eval(`return [...document.querySelectorAll('aside.files .views button')].some(b=>b.innerText.trim()==='Usage')`))
    await p.eval(`[...document.querySelectorAll('aside.files .views button')].find(b=>b.innerText.trim()==='Usage').click()`)
    const panel = () => p.eval("return document.querySelector('.aal-messages')?.innerText || ''")
    const box = name => `[...document.querySelectorAll('.settings:not([hidden]) .suboptions label')].find(l=>l.innerText.includes(${q(name)}))?.querySelector('input:enabled')`
    // the switches are in Settings, for all chats, and Usage leads there
    const flip = async (name, on) => { await p.eval(`document.querySelector('.aal-shadow button').click()`); await until(`${name}, ${on ? 'off' : 'on'}`, () => p.eval(`return ${box(name)}?.checked===${!on}`)); await p.eval(`${box(name)}.click()`); await until(`${name} changed`, () => p.eval(`return ${box(name)}?.checked===${on}`)); below = await p.eval(`return document.querySelectorAll('.suboptions input:enabled').length`); await p.eval(`document.querySelector('[data-session=${q(receiver.id)}]').click()`) }
    let below = 0
    await until('what it could save', async () => /Could save \d+ tokens[\s\S]*90% of them \(9 of 10\) could be shorter/.test(await panel()))
    await p.eval("document.querySelector('.aal-shadow').scrollIntoView({block:'start'})")
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'aal-usage-preview.png'))
    await flip('Pause everything', true)
    await until('paused', async () => (await report()).paused)
    assert.equal(below, 1, 'nothing below it can be changed')
    await send('Private body three')
    await flip('Pause everything', false)
    await until('resumed', async () => !(await report()).paused)
    await send('Private body four')
    await until('eleven observations', async () => (await report()).today?.count === 11)
    assert.equal((await report()).today.shorter, 9, 'a pause clears the comparison context')
    const file = () => fs.readFileSync(path.join(home, 'aal-shadow.json'), 'utf8')
    await until('persisted', () => JSON.parse(file()).profiles[0].days[0].count === 11)
    await flip('Send shorter messages', true)
    await until('live mode', async () => (await report()).live)
    const description = async () => (await use(sender)).tools.find(t => t.name === 'send_message').description
    const original = await description()
    assert.equal((await report()).direct, false)
    await flip('Ask agents to be brief', true)
    await until('concise handoffs persisted', () => JSON.parse(file()).direct)
    assert.match(await description(), /Copy IDs, paths and commands verbatim/)
    const change = settings => p.eval(`await bay.ask('aal-shadow',{id:${q(receiver.id)},...${q(settings)}})`)
    await change({paused:true})
    await until('paused persisted', () => JSON.parse(file()).paused)
    assert.equal(await description(), original)
    await change({paused:false, live:false})
    await until('shadow persisted', () => JSON.parse(file()).shadow_only)
    assert.equal(await description(), original)
    await change({live:true})
    await until('live again', () => !JSON.parse(file()).shadow_only)
    assert.match(await description(), /Copy IDs/)
    const label = 'Painting regression review for baseline revision'
    const rows = Array.from({length:8}, (_,i) => label + ': study ' + i).join('\n')
    await send(label + ': first observation')
    assert.equal((await use(sender, 'send_message', { to: receiver.id, message: rows })).isError, false)
    const received = () => fs.readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith('SAID '))
    await until('learned field sent to the actual engine input', () => received().some(l => l.includes('[AAL field X = ')))
    const compact = JSON.parse(received().find(l => l.includes('[AAL field X = ')).slice(5))
    assert.ok(compact.includes('[AAL field X = ' + label + ']\n' + rows.replaceAll(label + ': ', 'X: ')))
    assert.ok(compact.endsWith('[send_message to sender by name]'))
    await until('live delivery recorded', async () => (await report()).today?.delivered === 1)
    const live = (await report()).today
    assert.equal(live.learned, 1)
    assert.ok(live.saved > 0)
    console.log('Live AAL tokens avoided', live.saved)
    await until('new wording', async () => /\d+ tokens saved[\s\S]*instead of[\s\S]*\(1 of 13\)/.test(await panel()))
    await p.eval("document.querySelector('.aal-messages').scrollIntoView({block:'start'})")
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'aal-live.png'))
    assert.doesNotMatch(file(), /Private|shellbay-test-|Painting regression|study /)

    const other = await p.eval(`return await bay.ask('create',{command:${q(codex)},cwd:${q(home)}})`)
    const incoming = () => fs.readFileSync(log, 'utf8').split('\n').flatMap(line => {
      try { const req = JSON.parse(line); return req.method === 'turn/start' ? [req.params.input[0].text] : [] }
      catch { return [] }
    })
    for (const text of ['first note', 'second note']) {
      assert.equal((await use(sender, 'send_message', { to: other.id, message: text })).isError, false)
      await until('Codex received ' + text, () => incoming().some(t => t.includes(text)))
    }
    assert.match(incoming()[0], /To answer, use shellBay/)
    assert.ok(incoming()[1].endsWith('second note\n\n[send_message to sender by name]'))
    // A pasted copy looks exactly like an agent message, but comes through say.
    const pasted = incoming()[0].replace('first note', 'user paste')
    await p.eval(`await bay.say(${q(other.id)},${q(pasted)})`)
    await until('user input stays verbatim', () => incoming().includes(pasted))
  } finally { app.killTree(); await endKeeper(home) }
})

test('AAL prompt trial is turned on once for every chat, counts each apart, previews locally and never edits on send', async () => {
  const home = newHome(), { claude, log } = engines(home), app = await launch(home)
  try {
    const p = await app.page(), q = JSON.stringify
    await until('window', async () => /Start a session/.test(await p.text()))
    const make = () => p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    const a = await make(), b = await make()
    const report = (s, args={}) => p.eval(`return await bay.ask('aal-shadow',{id:${q(s.id)},...${q(args)}})`)
    const beta = on => p.eval(`await bay.ask('beta',{feature:'aal',on:${on}})`)
    const say = (s,text) => p.eval(`await bay.say(${q(s.id)},${q(text)})`)
    const draft = () => p.eval("return document.querySelector('.composer textarea')?.value")
    const put = text => p.eval(`const t=document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}))`)
    const click = name => p.eval(`[...document.querySelectorAll('.input-trial button')].find(b=>b.innerText.trim()===${q(name)}).click()`)
    const msg = 'I would like you to go ahead and review PrivateR139. Do not publish until both approve.'
    assert.equal((await report(a,{inputMode:true,preview:msg})).input,null)
    assert.match(await p.eval(`return await bay.ask('beta',{feature:'aal',option:'inputMode',on:true}).then(()=>'taken',(e)=>e.message)`), /Turn this beta feature on first/)
    await beta(true)
    assert.equal((await report(a)).input.enabled,false)
    await until('engine ready',()=>fs.existsSync(log) && fs.readFileSync(log,'utf8').split('--input-format').length>2)
    await p.eval(`document.querySelector('[data-session=${q(a.id)}]').click()`)
    await until('Usage tab',()=>p.eval("return [...document.querySelectorAll('aside.files .views button')].some(b=>b.innerText.trim()==='Usage')"))
    await p.eval("[...document.querySelectorAll('aside.files .views button')].find(b=>b.innerText.trim()==='Usage').click()")
    // the switches are in Settings, and a chat's Usage says where
    await until('the way to Settings',()=>p.eval("return !!document.querySelector('.aal-shadow button')"))
    assert.equal(await p.eval("return document.querySelectorAll('.usage input').length"),0)
    await p.eval("document.querySelector('.aal-shadow button').click()")
    const option = (name,more='') => `[...document.querySelectorAll('.settings:not([hidden]) .suboptions label')].find(l=>l.innerText.includes(${q(name)}))?.querySelector('input${more}')`
    await until('the switches',()=>p.eval(`return !!${option('Measure my prompts',':enabled')}`))
    assert.equal(await p.eval(`return ${option('Find similar prompts')}.disabled`),true,'it needs the other first')
    assert.match(await p.eval(`return await bay.ask('beta',{feature:'aal',option:'semantic',on:true}).then(()=>'taken',(e)=>e.message)`), /needs another switch/)
    await p.eval(`${option('Measure my prompts')}.click()`)
    await until('enabled',async()=> (await report(a)).input.enabled)
    assert.equal((await report(b)).input.enabled,true,'in the other chat too')
    await p.shot(path.join(process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), 'beta-switches.png'))
    await p.eval(`document.querySelector('[data-session=${q(a.id)}]').click()`)
    await until('tokenizer ready',async()=>!!(await report(a,{preview:msg})).input?.preview)
    await put(msg)
    await until('draft check',()=>p.eval("return !!document.querySelector('.input-trial button')"))
    await click('Check current draft')
    await until('suggestion',()=>p.eval("return !!document.querySelector('.input-trial pre')"))
    assert.equal(await draft(),msg)
    assert.equal((await report(a)).input.stats.n,0)
    await put('changed')
    await until('stale suggestion gone',()=>p.eval("return !document.querySelector('.input-trial pre')"))
    await put(msg)
    await click('Check current draft')
    await until('second preview',()=>p.eval("return !!document.querySelector('.input-trial pre')"))
    await click('Use in draft')
    await until('chosen edit',async()=>await draft()==='Please review PrivateR139. Do not publish until both approve.')
    assert.equal((await report(a)).input.stats.n,0)
    await say(a,msg)
    await say(b,msg)
    await until('verbatim',()=>fs.readFileSync(log,'utf8').includes('SAID '+q(msg)))
    await until('counted',async()=> (await report(a)).input.stats.n===1)
    await until('counted in the other chat',async()=> (await report(b)).input.stats.n===1)
    assert.ok((await report(a)).input.stats.edits>0)
    await report(a,{paused:true})
    await say(a,'paused')
    assert.equal((await report(a,{preview:msg})).input.preview,undefined)
    await report(a,{paused:false})
    await say(a,'x'.repeat(16385))
    assert.equal((await report(a)).input.stats.skipped,1)
    assert.equal((await report(a)).input.stats.n,1)
    if (process.env.SHELLBAY_TEST_MINILM) {
      assert.ok((await report(a)).input.ready)
      assert.equal((await report(a)).input.semantic,false)
      const first='Blind review all four paintings'
      const second='Check the 4 paintings blind'
      await report(a,{semantic:true})
      await say(a,first)
      assert.equal((await report(a)).input.samples,1)
      await say(b,'Other chat example is private')
      await say(a,'password should never count')
      assert.equal((await report(a)).input.samples,1)
      await put(second)
      await until('semantic control',()=>p.eval("return [...document.querySelectorAll('.input-trial button')].some(b=>b.innerText.trim()==='Find similar prompts')"))
      await click('Find similar prompts')
      await until('related prompt',()=>p.eval(`return document.querySelector('.related-prompts')?.innerText.includes(${q(first)})`),100000)
      assert.equal(await draft(),second)
      assert.doesNotMatch(fs.readFileSync(path.join(home,'aal-shadow.json'),'utf8'),/paintings/)
      const opposite='Reduce the monthly subscription fee'
      await say(a,opposite)
      const newDraft='Increase the monthly subscription fee'
      await put(newDraft)
      await until('new comparison',()=>p.eval("return [...document.querySelectorAll('.input-trial button')].some(b=>b.innerText.trim()==='Find similar prompts')"))
      await click('Find similar prompts')
      await until('comparison complete',()=>p.eval("const r=document.querySelector('.related-prompts');return r && !r.innerText.includes('Comparing')"),100000)
      assert.equal(await draft(),newDraft)
      assert.equal(await p.eval("return !!document.querySelector('.related-prompts button')"),false)
      const cleared=await report(a,{semantic:false})
      assert.equal(cleared.input.semantic,false)
      assert.equal((await report(a,{semantic:true})).input.samples,0)
    }
    await beta(false)
    await beta(true)
    assert.equal((await report(a)).input.stats.n,0,'the switch is kept, the counts are not')
    await report(a,{inputMode:false})
    assert.equal((await report(b)).input.enabled,false,'off for every chat')
    assert.doesNotMatch(fs.readFileSync(path.join(home,'aal-shadow.json'),'utf8'),/PrivateR139|inputMode/)
  } finally { app.killTree(); await endKeeper(home) }
})
