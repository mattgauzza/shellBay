// Takes the pictures for the README and the landing page, with made-up projects and chats on a drive of their own: node scripts/shots.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from '../test/app/drive.mjs'

const DRIVE = 'W:', out = path.resolve('site/media'), home = newHome(), later = newHome(), disk = path.join(home, 'disk')
if (fs.existsSync(`${DRIVE}/`)) throw new Error(`${DRIVE} is in use`)
fs.mkdirSync(disk); execFileSync('subst', [DRIVE, disk])
const at = (...p) => path.join(`${DRIVE}\\`, ...p), id = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`, HOUR = 3_600_000, DAY = 24 * HOUR
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
let when = Date.now() - 50 * HOUR
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: new Date(when).toISOString(), GIT_COMMITTER_DATE: new Date(when).toISOString() } })

// ---- projects
const shop = at('storefront'), notes = at('field-notes'), api = at('weather-api')
put(path.join(shop, 'src/cart/total.ts'), `import type { Line } from './types'\n\nexport function total(lines: Line[]) {\n  return lines.reduce((sum, l) => sum + Math.round(l.price * l.count * 100) / 100, 0)\n}\n`)
put(path.join(shop, 'src/cart/total.test.ts'), `import { total } from './total'\n\ntest('adds lines', () => {\n  expect(total([{ price: 2, count: 3 }])).toBe(6)\n})\n`)
put(path.join(shop, 'src/checkout/summary.tsx'), 'export const Summary = () => null\n')
for (const d of [notes, api]) put(path.join(d, 'README.md'), '# Notes\n')
put(path.join(shop, 'package.json'), JSON.stringify({ name: 'storefront', scripts: { dev: 'vite', build: 'vite build', test: 'vitest run' } }, null, 2))
put(path.join(api, 'server.mjs'), `import http from 'node:http'\nconsole.log('weather-api is ready on http://localhost:4100\\n')\nfor (const [t, p, ms] of [['09:12:04', '/forecast?city=lisbon', 212], ['09:12:09', '/forecast?city=oslo', 187], ['09:12:31', '/forecast?city=lisbon', 2], ['09:13:02', '/rain/tomorrow?city=osaka', 164], ['09:13:15', '/forecast?city=oslo', 1]]) console.log(t + '  GET ' + p + '  200  ' + ms + ' ms')\nhttp.createServer((q, s) => s.end('ok')).listen(4100, '127.0.0.1')\nsetTimeout(() => process.exit(), 240000)\n`)
for (const [d, b] of [[shop, 'fix/cart-rounding'], [notes, 'main'], [api, 'main']]) { git(d, 'init', '-q', '-b', b); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'Show the sale price once'); if (d === shop) for (const [t, h] of [['Shorten the checkout page', 27], ['Keep the cart when the page reloads', 22], ['Add tests for the cart total', 4]]) { when = Date.now() - h * HOUR; git(d, 'commit', '-q', '--allow-empty', '-m', t) } }
put(path.join(shop, 'src/cart/total.ts'), `import type { Line } from './types'\n\n/** Adds in whole cents, and rounds once at the end. */\nexport function total(lines: Line[]) {\n  const cents = lines.reduce((sum, l) => sum + l.price * l.count * 100, 0)\n  return Math.round(cents) / 100\n}\n`)
put(path.join(shop, 'src/cart/total.test.ts'), `import { total } from './total'\n\ntest('adds lines', () => {\n  expect(total([{ price: 2, count: 3 }])).toBe(6)\n})\n\ntest('half cents add up', () => {\n  expect(total([{ price: 0.335, count: 1 }, { price: 0.335, count: 1 }])).toBe(0.67)\n})\n`)
put(path.join(shop, 'reports/order-differences.csv'), 'order,before,after\n1042,18.31,18.30\n')
put(path.join(shop, 'reports/cart-before-after.png'), 'x')

// ---- what the agents' screens say
const C = '\x1b[38;2;217;119;87m', D = '\x1b[38;2;140;160;172m', B = '\x1b[1m', G = '\x1b[38;2;159;216;180m', R = '\x1b[38;2;255;179;161m', L = '\x1b[38;2;140;200;245m', O = '\x1b[0m', rule = `${D}${'─'.repeat(92)}${O}`
const asked = (t) => `\x1b[48;2;34;51;63m> ${t} \x1b[0m\n\n`
const scenes = {
  cart: {
    title: 'Fix cart rounding',
    screen: `${asked('The cart total is a cent off on some orders. Find out why and fix it.')}${G}●${O} ${B}Read${O}(src/cart/total.ts)\n  ${D}⎿  Read 5 lines${O}\n\n${G}●${O} Each line is rounded before the sum, so half cents add up. I'll add\n  in whole cents and round once at the end.\n\n${G}●${O} ${B}Update${O}(src/cart/total.ts)\n  ${D}⎿  Added 3 lines, removed 1 line${O}\n      ${R}4 -    ... sum + Math.round(l.price * l.count * 100) / 100, 0)${O}\n      ${G}5 +    const cents = lines.reduce((sum, l) => sum + l.price * l.count * 100, 0)${O}\n      ${G}6 +    return Math.round(cents) / 100${O}\n\n${G}●${O} I compared it with last month's orders. The list of differences is in\n  ${L}reports/order-differences.csv${O} and a picture is in\n  ${L}reports/cart-before-after.png${O}.\n\n${rule}\n ${B}Bash command${O}\n\n   npm test -- cart\n   ${D}Run the cart tests${O}\n\n Do you want to proceed?\n ${L}❯ 1. Yes${O}\n   2. Yes, and don't ask again for npm test\n   3. No, and tell Claude what to do differently\n\n ${D}Esc to cancel${O}`,
    events: [{ hook_event_name: 'UserPromptSubmit', prompt: 'The cart total is a cent off on some orders. Find out why and fix it.' }, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test -- cart' } }]
  },
  season: {
    title: 'Sort notes by season',
    screen: `${asked('Sort the notes by season and make an index page')}${G}●${O} ${B}Read${O}(notes/) \n  ${D}⎿  Read 84 files${O}\n\n${C}✻${O} Sorting… ${D}(1m 12s)${O}\n\n${rule}\n> \n${rule}`,
    events: [{ hook_event_name: 'UserPromptSubmit', prompt: 'Sort the notes by season and make an index page' }]
  },
  cache: { title: 'Cache the forecasts', chat: id(91), done: 'Forecasts are kept for ten minutes now. All 31 tests pass.', screen: `${asked('Keep forecasts for ten minutes')}• Forecasts are kept for ten minutes now. All 31 tests pass.\n\n` }
}
put(path.join(disk, 'scenes/scenes.json'), JSON.stringify(scenes))
for (const a of ['claude', 'codex']) put(path.join(disk, 'bin', `${a}.ps1`), `& '${process.execPath}' '${path.resolve('scripts/pretend-agent.mjs')}' ${a} @args\n`)

put(path.join(disk, 'bin/vite.cmd'), `@"${process.execPath}" "%~dp0vite.mjs"\r\n`)
put(path.join(disk, 'bin/vite.mjs'), `console.log('\\n  VITE ready in 212 ms\\n\\n  Local: http://localhost:5173/');setInterval(()=>{},1000)`)

// ---- past chats
const claude = path.join(home, 'c'), chats = path.join(claude, 'projects', 'a'), now = Date.now()
Object.assign(process.env, { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p'), SHELLBAY_HISTORY: '1', BROWSER_ARGS: '--force-device-scale-factor=2', SCENES: at('scenes').replaceAll('\\', '/') })
for (const [dir, emailAddress] of [[claude, 'sam@work.example'], [path.join(home, 'c-personal'), 'sam@home.example']]) { fs.mkdirSync(path.join(dir, 'projects'), { recursive: true }); put(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress } })) }
put(path.join(home, 'ssh_config'), 'Host studio\nHost away\nHost *\n  User sam\n')
Object.assign(process.env, { SHELLBAY_SSH_CONFIG: path.join(home, 'ssh_config'), SHELLBAY_SSH: path.resolve('app/target/debug/examples/pretend_ssh.exe') })
const line = (t, o) => JSON.stringify({ timestamp: new Date(t).toISOString(), ...o })
const chat = (n, title, cwd, when, ...said) => { put(path.join(chats, `${id(n)}.jsonl`), [...said.map((text, i) => line(when + i * 60_000, i % 2 ? { type: 'assistant', message: { content: [{ type: 'text', text }] } } : { type: 'user', entrypoint: 'cli', cwd, message: { content: text } })), line(when, { type: 'ai-title', aiTitle: title })].join('\n') + '\n'); fs.utimesSync(path.join(chats, `${id(n)}.jsonl`), when / 1000, when / 1000) }
chat(1, 'Checkout page copy', shop, now - 3 * HOUR, 'Rewrite the checkout page so it is shorter', 'Here is a shorter version. It says what happens when you press Pay.')
chat(2, 'Why the sale price shows twice', shop, now - DAY, 'The sale price shows twice on phones', 'The price was rounded in two places, so both were drawn. I kept the one in the cart.')
chat(3, 'Bird names in Latin', notes, now - DAY - 2 * HOUR, 'Add the Latin name to each bird', 'Done. Two had no match, and I listed them at the end of the page.')
chat(4, 'Rain chance is never 100%', api, now - 2 * DAY, 'Why is rain never 100%?', 'It is rounded down to the nearest ten before it is sent.')
chat(5, 'Move prices to whole cents', shop, now - 4 * DAY, 'Should prices be whole cents?', 'Yes. Sums of rounded prices drift by a cent on long orders.')
chat(6, 'Tide table for March', notes, now - 5 * DAY, 'Make a tide table for March', 'The table is in tides/march.md.')

let app = await launch(home)
try {
  const p = await app.page(), size = (width, height) => p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false })
  const click = (text, within = 'body') => p.eval(`const b=[...document.querySelector(${JSON.stringify(within)}).querySelectorAll('button,[role=tab]')].find(b=>b.innerText.trim().startsWith(${JSON.stringify(text)}));if(!b)throw new Error('no '+${JSON.stringify(text)});b.click()`)
  const shot = async (name) => { await p.eval(`document.activeElement?.blur()`); await sleep(900); await p.shot(path.join(out, name)) }
  await size(1360, 840)
  await until('the window', async () => /Start a session/.test(await p.text()))
  const start = (command, cwd, title) => p.eval(`const s=await bay.ask('create',${JSON.stringify({ command, cwd })});${title ? `await bay.ask('rename',{id:s.id,title:${JSON.stringify(title)}});` : ''}return s.id`)
  const cart = await start('W:\\bin\\claude.ps1 cart', shop, scenes.cart.title)
  await start('W:\\bin\\vite.cmd', shop, 'Dev server')
  await start('W:\\bin\\claude.ps1 season', notes, scenes.season.title)
  const cache = await start('W:\\bin\\codex.ps1 cache', api, scenes.cache.title)
  await until('them all', async () => { const t = await p.text(); return /Needs you/.test(t) && /Working/.test(t) && /Done/.test(t) }, 30_000)
  // the files panel goes by the chat's own log
  const chatId = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find((s) => s.id === cart).chatId
  const tool = (name, file) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: { file_path: path.join(shop, file) } }] } })
  put(path.join(chats, `${chatId}.jsonl`), [
    line(now - 60_000, { type: 'user', entrypoint: 'cli', cwd: shop, message: { content: 'The cart total is a cent off on some orders. Find out why and fix it.' } }),
    ...[tool('Read', 'src/checkout/summary.tsx'), tool('Edit', 'src/cart/total.test.ts'), tool('Edit', 'src/cart/total.ts')].map((o) => line(now - 50_000, o)),
    line(now - 40_000, { type: 'assistant', message: { content: [{ type: 'text', text: 'The list of differences is in `reports/order-differences.csv` and a picture is in `reports/cart-before-after.png`.' }] } }),
    line(now, { type: 'ai-title', aiTitle: scenes.cart.title })].join('\n') + '\n')
  await p.eval(`document.querySelector('[data-session="${cart}"]').click()`)
  await p.eval(`if(!document.querySelector('.files'))document.querySelector('[aria-label="Files"]').click()`)
  await until('the files', async () => /Mentioned in the chat\s+[\s\S]*order-differences\.csv/.test(await p.text()))
  await shot('app.png')
  await click('Review', '.files'); await until('the changes', async () => /const cents|Nothing has changed/.test(await p.eval(`const b=[...document.querySelectorAll('.review .file')].find(b=>b.innerText.startsWith('total.ts'));b?.click();return document.querySelector('main').innerText`))); await shot('review.png')
  await click('History', '.menu'); await until('the chats', async () => /Checkout page copy[\s\S]*Tide table/.test(await p.eval(`return document.querySelector('.history').innerText`)))
  await p.eval(`const i=document.querySelector('.history input[type=search]');i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'rounded');i.dispatchEvent(new Event('input',{bubbles:true}))`)
  await until('the matches', () => p.eval(`return document.querySelectorAll('.history mark').length>=3`)); await shot('history.png')

  // only a part of the window
  const part = async (name, where) => {
    await p.eval(`document.activeElement?.blur()`); await sleep(900)
    const b = await p.eval(`const r=document.querySelector(${JSON.stringify(where)}).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}`)
    put(path.join(out, name), Buffer.from((await p.send('Page.captureScreenshot', { format: 'png', clip: { ...b, scale: 1 } })).data, 'base64'))
  }
  // the page of a project
  await click('storefront', 'aside nav'); await until('its page', async () => /Commands[\s\S]*Last commits[\s\S]*Add tests for the cart total/.test(await p.eval(`return document.querySelector('.project-page:not([hidden])')?.innerText ?? ''`)))
  await p.eval(`const t=document.querySelector('.project-page textarea');t.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Ask about the refund emails before the sale starts');t.dispatchEvent(new Event('input',{bubbles:true}))`)
  await shot('project.png')
  // whose account a new session uses
  await click('New session', '.menu'); await until('the accounts', () => p.eval(`return /sam@work/.test(document.querySelector('dialog')?.innerHTML ?? '')`)); await part('account.png', 'dialog'); await click('Cancel', 'dialog')
  // servers
  await click('Servers', '.menu'); await until('how they are', async () => /12 days/.test(await p.text())); await shot('servers.png')
  // what was left running
  // started by something that has ended, as an agent's would be. It ends by itself
  const left = Number(execFileSync('powershell', ['-NoProfile', '-Command', `(Start-Process node -ArgumentList server.mjs -WindowStyle Hidden -PassThru -WorkingDirectory '${api}').Id`], { windowsHide: true, env: { ...process.env, SHELLBAY_SESSION: cache } }).toString())
  try {
    await until('it in the list', () => p.eval(`const b=[...document.querySelectorAll('aside .helper.runs')].find(b=>/Port 4100/.test(b.innerText));b?.click();return !!b`), 40_000)
    await sleep(2500); await shot('background.png')
  } finally { process.kill(left) }
  // what is open in other terminals. The real list has what is open on this computer, so the page is given one
  const others = [[1, 'Checkout page copy', shop, 'claude', 212], [3, 'Bird names in Latin', notes, 'claude', 238], [0, 'Retry failed forecasts', api, 'codex', 94], [0, 'npm run watch', shop, null, 61]].map(([n, title, folder, agent, mb], i) => ({
    pid: 4_000_100 + i, name: agent ?? 'PowerShell', agent, title, folder, project: path.basename(folder), projectRoot: folder, beganThere: false, runs: agent ? '' : title,
    load: { cpu: 0, cores: 8, memory: mb * 1024 * 1024, processes: 2 }, window: true, chat: n ? id(n) : null, working: n === 3
  }))
  await p.eval(`const all=${JSON.stringify(others)};bay.outside=async()=>all`)
  await click('Live terminals', '.menu')
  const live = () => p.eval(`return document.querySelector('.live')?.innerText.split(/outside shellbay/i)[1] ?? ''`)
  await until('the others', async () => { const t = await live(); return others.every((o) => t.includes(o.title)) && (t.match(/Show its window/g) ?? []).length === others.length })
  await shot('live.png')
  p.close()

  // the morning after the power went out
  app.killTree(); await endKeeper(home)
  const garden = at('garden-planner'); put(path.join(garden, 'README.md'), '# Garden\n')
  const last = [[11, 'Import last year\'s orders', shop, 'Import last year\'s orders and check the totals', 1], [12, 'Checkout on small phones', shop, 'The pay button is cut off on small phones'], [13, 'Retry failed forecasts', api, 'Retry when the forecast service is down', 1], [14, 'Rename the wind fields', api, 'Use the same names for wind everywhere'], [15, 'Sort photos by species', notes, 'Sort all the photos by species', 1], [16, 'Migration dates', notes, 'When did the swallows leave each year?'], [17, 'Frost warnings', garden, 'Warn me two days before a frost']]
  for (const [n, title, cwd, text] of last) chat(n, title, cwd, now - n * 60_000, text, 'On it.')
  put(path.join(later, 'outside.json'), JSON.stringify({ cut: [], open: [...last.map(([n, , , , busy]) => ({ agent: 'claude', chatId: id(n), working: !!busy, pid: 4_000_000 + n, began: 5 })), { agent: 'shell', chatId: 'shell-4000099-5', working: false, pid: 4_000_099, began: 5, shell: ['PowerShell', garden, 'npm run dev'] }] }))
  app = await launch(later)
  const q = await app.page()
  await q.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 1000, deviceScaleFactor: 2, mobile: false })
  await until('the offer', async () => /you had open/.test(await q.text()))
  await q.eval(`[...document.querySelectorAll('.was-open button')].find(b=>b.innerText==='Choose').click()`)
  await until('the list', async () => /8 sessions in 4 projects/.test(await q.eval(`return document.querySelector('dialog')?.innerText ?? ''`))).catch(async (e) => { throw new Error(`${e.message}: ${await q.text()}`) })
  await q.eval(`document.activeElement?.blur()`); await sleep(900)
  // only the dialog: what is open on this computer can be seen behind it
  const b = await q.eval(`const r=document.querySelector('dialog').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}`)
  put(path.join(out, 'left-off.png'), Buffer.from((await q.send('Page.captureScreenshot', { format: 'png', clip: { ...b, scale: 1 } })).data, 'base64'))
  q.close()
} finally { app.killTree(); await endKeeper(home); await endKeeper(later); execFileSync('subst', [DRIVE, '/D']) }
