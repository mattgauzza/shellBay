// Records the showcase video, with made-up projects on a drive of their own: node scripts/demo.mjs
// Writes out/media/showcase-16x9.mp4 (LinkedIn, X), showcase-4x5.mp4 (Instagram) and showcase.gif (GitHub).
// The captions are in CAPTIONS below.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from '../test/app/drive.mjs'

const CAPTIONS = [
  'Claude Code, Codex and Copilot\nin one app',
  'Watch it work, and steer it\nwhile it works',
  'Your agents can message each other',
  'Idle chats sleep, and wake up\nwith the servers they ran',
  'Restart your PC and\nyour chats come back',
  ''
]
// what each scene shows in the 4:5 cut, in the window's own pixels (1360 by 840)
const CROPS = [{ x: 0, y: 0, w: 640, h: 800 }, { x: 270, y: 74, w: 800, h: 766 }, { x: 0, y: 40, w: 1071, h: 800 }, { x: 0, y: 0, w: 1071, h: 840 }, { x: 0, y: 0, w: 1071, h: 840 }, { x: 0, y: 0, w: 1360, h: 840 }]

const DRIVE = 'W:', media = path.resolve('out/media'), home = newHome(), disk = path.join(home, 'disk'), frames = path.join(home, 'frames')
if (fs.existsSync(`${DRIVE}/`)) throw new Error(`${DRIVE} is in use`)
fs.mkdirSync(disk); fs.mkdirSync(frames); execFileSync('subst', [DRIVE, disk])
const at = (...p) => path.join(`${DRIVE}\\`, ...p)
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { stdio: 'pipe' })

// ---- projects
const shop = at('storefront'), orders = at('orders-api'), notes = at('field-notes')
put(path.join(shop, 'src/cart/total.ts'), `import type { Line } from './types'\n\nexport function total(lines: Line[]) {\n  return lines.reduce((sum, l) => sum + Math.round(l.price * l.count * 100) / 100, 0)\n}\n`)
put(path.join(shop, 'src/cart/total.test.ts'), `import { total } from './total'\n\ntest('adds lines', () => {\n  expect(total([{ price: 2, count: 3 }])).toBe(6)\n})\n`)
put(path.join(shop, 'src/checkout/summary.tsx'), 'export const Summary = () => null\n')
put(path.join(shop, 'README.md'), '# Storefront\n\n## Prices\n')
put(path.join(shop, 'package.json'), JSON.stringify({ name: 'storefront', scripts: { dev: 'vite', preview: 'vite preview', test: 'vitest run' } }, null, 2))
put(path.join(orders, 'src/orders/total.ts'), 'export const total = () => 0\n')
put(path.join(notes, 'README.md'), '# Field notes\n')
for (const [d, b] of [[shop, 'fix/cart-rounding'], [orders, 'main'], [notes, 'main']]) { git(d, 'init', '-q', '-b', b); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'Start') }

const agent = path.resolve('scripts/demo-agent.mjs')
for (const a of ['claude', 'codex']) put(path.join(disk, `bin/${a}.cmd`), `@"${process.execPath}" "${agent}" ${a} %*\r\n`)
put(path.join(disk, 'bin/copilot.cmd'), `@"${process.execPath}" "%~dp0copilot.mjs"\r\n`)
put(path.join(disk, 'bin/copilot.mjs'), `const g='\\x1b[38;2;140;160;172m',o='\\x1b[0m',b='\\x1b[1m';process.stdout.write('\\x1b]0;Sort notes by season\\x07'+b+'> Sort the notes by season and make an index page'+o+'\\r\\n\\r\\n● Read notes/ '+g+'(84 files)'+o+'\\r\\n● Sorting notes into spring, summer, autumn and winter\\r\\n');setInterval(()=>{},1000)`)
put(path.join(disk, 'bin/vite.cmd'), `@"${process.execPath}" "%~dp0vite.mjs"\r\n`)
put(path.join(disk, 'bin/vite.mjs'), `console.log('\\n  VITE ready in 212 ms\\n\\n  Local: http://localhost:5173/');setInterval(()=>{},1000)`)
const claudeDir = path.join(home, 'c')
put(path.join(claudeDir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'sam@work.example' } })); fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true })
put(path.join(home, 'ssh_config'), '') // none of this PC's own servers in the pictures
Object.assign(process.env, { SHELLBAY_SSH_CONFIG: path.join(home, 'ssh_config'), SHELLBAY_ENGINE: '1', SHELLBAY_HISTORY: '1', SHELLBAY_SLEEP_MS: '45000', CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })

// ---- the recording: frames in scenes, each frame kept with when it was taken
const scenes = CAPTIONS.map(() => [])
let p, scene = -1, rolling = false, stopped = false
const recorder = (async () => {
  for (;;) {
    if (stopped) return
    if (!rolling || !p) { await sleep(20); continue }
    const t = Date.now(), s = scene
    try { const data = (await p.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 })).data; if (rolling && s === scene && data) { const f = path.join(frames, `${s}-${String(scenes[s].length).padStart(4, '0')}.jpg`); fs.writeFileSync(f, Buffer.from(data, 'base64')); scenes[s].push([f, t]) } } catch { await sleep(50) }
  }
})()
const roll = (s) => { scene = s; rolling = true }, cut = async () => { rolling = false; await sleep(250) }

let app = await launch(home)
try {
  const q = JSON.stringify
  const attach = async () => { p = await app.page(); await p.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 840, deviceScaleFactor: 2, mobile: false }) }
  await attach()
  await until('the window', async () => /Start a session/.test(await p.text()))
  const start = (command, cwd, title) => p.eval(`const s=await bay.ask('create',${q({ command, cwd })});await bay.ask('rename',{id:s.id,title:${q(title)}});return s.id`)
  const open = (id) => p.eval(`document.querySelector('[data-session=${q(id)}]').click()`)
  const ready = () => until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`), 30_000)
  const write = (text) => p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
  const type = async (text) => { for (let i = 1; i <= text.length; i += 2) { await write(text.slice(0, i)); await sleep(26) } await write(text) }
  const page = () => p.eval(`return document.querySelector('.reading-view')?.innerText ?? ''`)
  const row = (id) => p.eval(`return document.querySelector('[data-session=${q(id)}]')?.innerText ?? ''`)
  const tell = async (id, text) => { await open(id); await ready(); await write(text); await p.key('Enter') }

  // ---- the chats, before the recording starts
  const ordersChat = await start('W:\\bin\\codex.cmd', orders, 'Order totals')
  await tell(ordersChat, 'Get ready to work on order totals')
  await until('it ready', async () => /tests pass/.test(await page()), 30_000)
  await start('W:\\bin\\copilot.cmd', notes, 'Sort notes by season')
  const docs = await start('W:\\bin\\claude.cmd', shop, 'Update the README')
  await tell(docs, 'Add the rounding rule to the README')
  await until('it to ask', async () => /Needs you/.test(await row(docs)), 30_000)
  const preview = await start('W:\\bin\\claude.cmd', shop, 'Preview the store')
  await tell(preview, 'Start a preview of the store')
  await until('the preview', async () => /localhost:4173/.test(await page()), 30_000)
  await start('W:\\bin\\vite.cmd', shop, 'Dev server')
  const cart = await start('W:\\bin\\claude.cmd', shop, 'Fix cart rounding')
  await open(cart); await ready()
  await p.eval(`if(!document.querySelector('.files'))document.querySelector('[aria-label="Files"]')?.click()`)
  await sleep(1500)

  // 1: every agent in one place
  roll(0); await sleep(4000)
  // 2: a turn, with a message sent while it works
  roll(1)
  await type('The cart total is a cent off on some orders. Find out why and fix it.')
  await sleep(400); await p.key('Enter')
  await until('the tests', async () => /npm test/.test(await page()), 30_000)
  await type('Also check the checkout page')
  await sleep(300); await p.key('Enter')
  await until('the answer', async () => /all 6 cart tests pass/.test(await page()), 60_000)
  // 3: it asks the Codex chat, which answers in its own chat
  roll(2)
  await until('the message sent', async () => /Its answer will show up here/.test(await page()), 30_000)
  await sleep(1800)
  await open(ordersChat)
  await until('Codex done', async () => /14 orders tests pass/.test(await page()), 30_000)
  await sleep(2500)
  await cut()

  // 4: the preview chat falls asleep, and wakes with its server
  await open(cart)
  await until('the preview chat asleep', async () => /Asleep/.test(await row(preview)), 120_000)
  roll(3); await sleep(2200)
  await open(preview)
  await until('it awake', async () => !/Asleep/.test(await row(preview)), 30_000)
  await sleep(2500)
  // the list shows its server running again
  await until('the server back', async () => /4173/.test(await p.eval(`return document.querySelector('nav')?.innerText ?? ''`)), 20_000).catch(() => {})
  await sleep(2500)
  await cut()

  // 5: everything stops, and comes back
  // as a restart does: the keeper and every program it runs stop without warning
  const keeper = JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid
  try { execFileSync('taskkill', ['/PID', String(keeper), '/T', '/F'], { stdio: 'ignore' }) } catch { /* already gone */ }
  app.killTree(); p = null
  await sleep(1500)
  app = await launch(home); await attach()
  await until('the chats back', async () => /Fix cart rounding/.test(await p.text()), 60_000)
  roll(4); await sleep(1500)
  await sleep(1500)
  await until('the cart chat', () => p.eval(`return !!document.querySelector('[data-session=${q(cart)}]')`))
  await open(cart)
  await sleep(3500)
  await cut()

  // 6: the end card
  await p.eval(`document.body.innerHTML='<div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;background:#14212a;color:#e8eef2;font-family:Segoe UI,sans-serif"><div style="font-size:84px;font-weight:600;letter-spacing:-1px">shellBay</div><div style="font-size:30px;color:#a9bac4">Free and open source for Windows</div><div style="font-size:26px;color:#8cc8f5;margin-top:10px">github.com/mattgauzza/shellBay</div></div>'`)
  await sleep(300); roll(5); await sleep(3500); await cut()
} catch (e) {
  // what the window showed when it went wrong
  if (p) await p.shot(path.resolve('out/media/demo-failed.png')).catch(() => {})
  throw e
} finally {
  stopped = true; await recorder
  await endKeeper(home).catch(() => {})
  app.killTree()
  execFileSync('subst', [DRIVE, '/d'])
}

// ---- the videos
fs.mkdirSync(media, { recursive: true })
const FONT = 'C\\:/Windows/Fonts/seguisb.ttf', BG = '0x14212a'
const ff = (...a) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit' })
const list = (s) => { const f = scenes[s], file = path.join(frames, `scene${s}.txt`); put(file, f.map(([x, t], i) => `file '${x.replaceAll('\\', '/')}'\nduration ${(((f[i + 1]?.[1] ?? t + 120) - t) / 1000).toFixed(3)}`).join('\n') + `\nfile '${f.at(-1)[0].replaceAll('\\', '/')}'\n`); return file }
// one drawtext a line, as a line break draws as a box. Each line is centred, and the lines are centred in the band above the window
const captions = (s, size, band) => {
  const lines = CAPTIONS[s].split('\n').filter(Boolean), gap = Math.round(size * 1.3), top = Math.round((band - gap * lines.length) / 2 + (gap - size) / 2)
  return lines.map((l, i) => { const f = path.join(frames, `caption${s}-${i}-${size}.txt`); put(f, l); return `,drawtext=fontfile='${FONT}':textfile='${f.replaceAll('\\', '/').replace(':', '\\:')}':fontcolor=0xe8eef2:fontsize=${size}:x=(w-text_w)/2:y=${top + i * gap}` }).join('')
}
const parts = { wide: [], tall: [], gif: [] }
for (let s = 0; s < scenes.length; s++) {
  if (!scenes[s].length) continue
  const input = ['-f', 'concat', '-safe', '0', '-i', list(s)]
  const wide = path.join(frames, `wide${s}.mp4`), tall = path.join(frames, `tall${s}.mp4`), c = CROPS[s]
  ff(...input, '-vf', `fps=30,scale=1506:930:flags=lanczos,pad=1920:1080:207:150:${BG}${captions(s, 44, 150)}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', wide)
  ff(...input, '-vf', `fps=30,crop=${c.w * 2}:${c.h * 2}:${c.x * 2}:${c.y * 2},scale=1040:1040:force_original_aspect_ratio=decrease:flags=lanczos,pad=1080:1080:(ow-iw)/2:(oh-ih)/2:${BG},pad=1080:1350:0:270:${BG}${captions(s, 60, 270)}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', tall)
  parts.wide.push(wide); parts.tall.push(tall)
}
for (const [name, files] of [['showcase-16x9.mp4', parts.wide], ['showcase-4x5.mp4', parts.tall]]) {
  const l = path.join(frames, `${name}.txt`); put(l, files.map((f) => `file '${f.replaceAll('\\', '/')}'`).join('\n'))
  ff('-f', 'concat', '-safe', '0', '-i', l, '-c', 'copy', '-movflags', '+faststart', path.join(media, name))
}
ff('-i', path.join(media, 'showcase-16x9.mp4'), '-vf', 'fps=10,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5', path.join(media, 'showcase.gif'))
console.log(scenes.map((f, i) => `scene ${i + 1}: ${f.length} frames, ${f.length ? ((f.at(-1)[1] - f[0][1]) / 1000).toFixed(1) : 0} s`).join('\n'))
