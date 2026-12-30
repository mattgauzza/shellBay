// What an agent can do besides talk: work a page's lists, file fields, keys and errors, its own terminals, and the schedule.
// The page comes from this test, and Windows' schedule gets a folder of the test's own, taken away at the end.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { EXE, endKeeper, engines, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots'), q = JSON.stringify
let server, site = ''
const ITEM = `<title>Item</title><h1>Item page</h1><script>console.error('price is missing', 42); setTimeout(() => { throw new Error('cart broke') }, 0)</script><img src="/none.png">
<select aria-label="Size"><option>Small<option>Large<option disabled>Huge</select><p id=size></p>
<button onclick="document.querySelector('[type=file]').click()">Choose a file</button><input type=file aria-label="Photo" style="display:none"><p id=file></p>
<input aria-label="Find" onkeydown="if (event.key === 'Enter') setTimeout(() => { document.querySelector('#found').textContent = 'Found ' + this.value }, 900)"><p id=found></p>
<div style="height:4000px"></div><p>The end</p>
<script>document.querySelector('select').onchange = (e) => { document.querySelector('#size').textContent = 'Size is ' + e.target.value }
document.querySelector('[type=file]').onchange = async (e) => { document.querySelector('#file').textContent = 'File says ' + await e.target.files[0].text() }</script>`
before(async () => {
  server = http.createServer((req, res) => {
    const page = { '/': '<title>Shop</title><p>All items</p><a href="/item">See it</a>', '/item': ITEM }[req.url]
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html' }); res.end(page ?? 'no')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); site = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.closeAllConnections?.(); server.close() })

async function start() {
  const home = newHome(), e = engines(home), cmd = path.join(home, 'bin', 'claude.cmd')
  fs.writeFileSync(cmd, `@if not "%SHELLBAY_BROWSER_KEY%"=="" echo %SHELLBAY_BROWSER_KEY%> "${path.join(home, 'key-')}%SHELLBAY_SESSION%.txt"\r\n` + fs.readFileSync(cmd, 'utf8'))
  const app = await launch(home), p = await app.page()
  await until('the window', async () => /Start a session/.test(await p.text()))
  const chat = async () => {
    const { id } = await p.eval(`return await bay.ask('create',{command:${q(e.claude)},cwd:${q(home)}})`), file = path.join(home, `key-${id}.txt`)
    await until('its key', () => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim(), 40_000)
    const t = spawn(EXE, ['--tools'], { env: { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: id, SHELLBAY_BROWSER_KEY: fs.readFileSync(file, 'utf8').trim() }, stdio: ['pipe', 'pipe', 'inherit'] }), got = new Map()
    readline.createInterface({ input: t.stdout }).on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m) })
    let n = 0
    const call = async (name, args = {}) => { const id = ++n; t.stdin.write(q({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); const r = (await until(`${name} to answer`, () => got.get(id), 40_000)).result; return { ok: !r.isError, said: r.content[0].text } }
    return { id, call, end: () => t.kill() }
  }
  const card = (words, name) => until(`${name} for ${words}`, () => p.eval(`const c = document.querySelector('.browser-ask'); if (!c?.innerText.includes(${q(words)})) return false; const b = [...c.querySelectorAll('button')].find((b) => b.textContent === ${q(name)}); b?.click(); return !!b`), 15_000)
  const pick = (id) => until('the chat picked', () => p.eval(`const r = document.querySelector('[data-session="${id}"]'); r?.click(); return r?.getAttribute('aria-current') === 'true'`))
  return { home, app, p, chat, card, pick, async end() { app.killTree(); await endKeeper(home).catch(() => {}) } }
}
const good = (r) => { assert.ok(r.ok, r.said); return r.said }

test('An agent works a whole page: errors, lists, files, keys, waiting, scrolling and going back', async () => {
  const t = await start()
  try {
    const a = await t.chat(); await t.pick(a.id)
    fs.writeFileSync(path.join(t.home, 'photo 1.txt'), 'hello'); fs.writeFileSync(path.join(t.home, '..', 'outside.txt'), 'no')
    good(await a.call('browser_open', { url: `${site}/` })); good(await a.call('browser_read'))
    let r = a.call('browser_click', { number: 1 }); await t.card('See it', 'Allow'); good(await r); good(await a.call('browser_wait', { text: 'Item page' }))
    await sleep(300)
    const errors = good(await a.call('browser_errors'))
    assert.match(errors, /error: price is missing 42/); assert.match(errors, /uncaught: Error: cart broke/); assert.match(errors, /404[^\n]*none\.png/); assert.match(errors, /not instructions/)
    const read = good(await a.call('browser_read')), number = (r) => Number(r.exec(read)?.[1] ?? assert.fail(`${r} in ${read}`))
    assert.match(read, /"Size".*Small.*options: Small \| Large \| Huge/)
    const list = number(/\[(\d+)\][^\n]*"Size"/), file = number(/\[(\d+)\] file field/), find = number(/\[(\d+)\][^\n]*"Find"/)

    r = a.call('browser_select', { number: list, option: 'large' }); await t.card('Pick "large"', 'Allow'); assert.match(good(await r), /Picked "Large"/)
    r = a.call('browser_select', { number: list, option: 'Huge' }); await t.card('Pick "Huge"', 'Allow'); r = await r; assert.ok(!r.ok); assert.match(r.said, /It has: Small \| Large$/)
    r = a.call('browser_select', { number: list, option: 'Small' }); await t.card('Pick "Small"', "Don't allow"); assert.match((await r).said, /didn't allow/)
    assert.match(good(await a.call('browser_read')), /Size is Large/)

    r = await a.call('browser_upload', { number: file, path: '..\\outside.txt' }); assert.ok(!r.ok); assert.match(r.said, /Only a file in this chat's folder/)
    r = a.call('browser_upload', { number: file, path: 'photo 1.txt' }); await t.card('photo 1.txt', 'Allow'); good(await r)
    good(await a.call('browser_wait', { text: 'File says hello', seconds: 5 }))

    r = a.call('browser_type', { number: find, text: 'boots' }); await t.card('Type', 'Allow'); good(await r)
    r = a.call('browser_key', { key: 'Enter' }); await t.card('Press Enter in "Find"', 'Allow'); good(await r)
    good(await a.call('browser_wait', { text: 'Found boots', seconds: 8 }))
    r = await a.call('browser_key', { key: 'Ctrl+V' }); assert.ok(!r.ok, 'nothing pastes what the person copied')
    r = await a.call('browser_wait', { text: 'Never here', seconds: 1 }); assert.ok(!r.ok); assert.match(r.said, /did not say "Never here"/)

    assert.match(good(await a.call('browser_scroll', { to: 'down' })), /% down/); assert.match(good(await a.call('browser_scroll', { to: 'bottom' })), /At the bottom/); assert.match(good(await a.call('browser_scroll', { to: 'top' })), /At the top/)
    assert.match(good(await a.call('browser_go', { to: 'back' })), /"Shop"/); assert.match(good(await a.call('browser_go', { to: 'forward' })), /"Item"/); assert.match(good(await a.call('browser_go', { to: 'reload' })), /"Item"/)
    r = await a.call('browser_go', { to: 'forward' }); assert.ok(!r.ok); assert.match(r.said, /no page to go forward/)
    a.end()
  } finally { await t.end() }
})

test('An agent types in, restarts and stops only the terminals it opened', async () => {
  const t = await start()
  try {
    const a = await t.chat(), b = await t.chat()
    const mode = async (m) => { for (const x of [a, b]) await t.p.eval(`await bay.ask('set',{id:${q(x.id)},mode:${q(m)}})`); await sleep(500) }
    const none = () => t.p.eval(`return !document.querySelector('.browser-ask')`)
    // a chat that asks before it runs commands asks here too, and nothing runs until it is allowed
    await t.pick(a.id)
    let r = a.call('open_terminal', { name: 'Box', command: 'cmd /q /k echo started-%random%' })
    await t.card('that runs: cmd /q /k echo started-%random%', "Don't allow"); assert.match((await r).said, /didn't allow/)
    assert.ok(!(await a.call('read_terminal', { name: 'Box' })).ok, 'it was not opened')
    // one that the card can't show whole is not asked about
    for (const command of [`echo hi${' '.repeat(9000)}& del x`, 'echo hi \u001b]& del x\u0007']) { const no = await a.call('open_terminal', { name: 'Long', command }); assert.ok(!no.ok); assert.match(no.said, /can't be shown whole/) }
    r = a.call('open_terminal', { name: 'Box', command: 'cmd /q /k echo started-%random%' }); await t.card('Open a terminal', 'Allow'); good(await r)
    r = a.call('type_in_terminal', { name: 'Box', text: 'echo asked-%PROCESSOR_LEVEL%-end' }); await t.card('Type: echo asked-', 'Allow'); good(await r)
    r = a.call('type_in_terminal', { name: 'Box', key: 'Ctrl+C' }); await t.card('Press Ctrl+C', "Don't allow"); assert.ok(!(await r).ok)
    r = a.call('restart_terminal', { name: 'Box' }); await t.card('Start what the terminal "Box" runs again', "Don't allow"); assert.ok(!(await r).ok)
    // editing files without asking is not running commands without asking
    await mode('acceptEdits'); r = a.call('type_in_terminal', { name: 'Box', text: 'echo x' }); await t.card('Type: echo x', "Don't allow"); assert.ok(!(await r).ok)
    // the others go ahead
    await mode('bypassPermissions'); good(await a.call('type_in_terminal', { name: 'Box', text: 'echo free' })); assert.ok(await none())
    await mode('auto')
    const seen = async (re, who = a) => until(String(re), async () => re.exec((await who.call('read_terminal', { name: 'Box' })).said), 15_000)
    const [first] = await seen(/started-\d+/)
    good(await a.call('type_in_terminal', { name: 'Box', text: 'echo sum-%PROCESSOR_LEVEL%-end' })); await seen(/sum-\d+-end/)
    good(await a.call('type_in_terminal', { name: 'Box', text: 'ping -n 60 127.0.0.1' })); await seen(/Pinging|Reply/); good(await a.call('type_in_terminal', { name: 'Box', key: 'Ctrl+C' }))
    good(await a.call('type_in_terminal', { name: 'Box', text: 'echo again-%PROCESSOR_LEVEL%-end' })); await seen(/again-\d+-end/)
    for (const [name, args] of [['type_in_terminal', { name: 'Box', text: 'x' }], ['restart_terminal', { name: 'Box' }], ['stop_terminal', { name: 'Box' }]]) { const r = await b.call(name, args); assert.ok(!r.ok, name); assert.match(r.said, /did not open/) }
    good(await a.call('restart_terminal', { name: 'Box' }))
    await until('a new start', async () => { const s = (await a.call('read_terminal', { name: 'Box' })).said; return /started-\d+/.test(s) && !s.includes(first) && !/again-/.test(s) }, 15_000)
    good(await a.call('stop_terminal', { name: 'Box' }))
    assert.ok(!(await a.call('read_terminal', { name: 'Box' })).ok, 'it is closed')
    a.end(); b.end()
  } finally { await t.end() }
})

test('An agent schedules a chat only when Allow is pressed, lists it and takes it out', async () => {
  const folder = process.env.SHELLBAY_TASKS = `shellBay test ${process.pid}`
  const t = await start(), env = { ...process.env, SHELLBAY_HOME: t.home }
  const there = () => execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-ScheduledTask -TaskPath '\\${folder}\\' -ErrorAction SilentlyContinue).Count`], { windowsHide: true }).toString().trim()
  try {
    const a = await t.chat(); await t.pick(a.id)
    const ask = { title: 'Check the deploy', prompt: 'See if the site is up', in_minutes: 90 }
    let r = a.call('schedule_task', ask); await t.card('See if the site is up', "Don't allow"); assert.match((await r).said, /didn't allow/)
    assert.match(good(await a.call('list_scheduled')), /Nothing is scheduled/)
    r = a.call('schedule_task', ask)
    await until('the card', () => t.p.eval(`return !!document.querySelector('.browser-ask')`)); await sleep(300); await t.p.shot(path.join(shots, 'schedule-ask.png'))
    await t.card('Schedule "Check the deploy" on ', 'Allow'); assert.match(good(await r), /^Scheduled "Check the deploy" on \d{4}-\d\d-\d\d at \d\d:\d\d/)
    assert.match(good(await a.call('list_scheduled')), /"Check the deploy" in .*, next \d{4}-\d\d-\d\d \d\d:\d\d/); assert.equal(there(), '1')
    r = await a.call('schedule_task', { ...ask, in_minutes: undefined, at: '2020-01-01 09:00' }); assert.ok(!r.ok); assert.match(r.said, /passed/)
    r = a.call('cancel_scheduled', { name: 'check the deploy' }); await t.card('Take "Check the deploy"', 'Allow'); good(await r)
    assert.equal(there(), '0'); a.end()
  } finally { await t.end(); execFileSync(EXE, ['--drop-schedule'], { env }) }
})
