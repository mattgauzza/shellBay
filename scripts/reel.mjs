// Records the showcase as a phone video, with made-up projects on a drive of their own: node scripts/reel.mjs
// Each shot is cropped close to what happens in it, so the app reads on a phone.
// Writes out/media/reel-9x16.mp4 (Instagram Reels, TikTok, Shorts) and out/media/reel-4x5.mp4 (a feed post).
// The captions are in CAPTIONS below. scripts/demo.mjs makes the wide one, for LinkedIn and X.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, sleep, until } from '../test/app/drive.mjs'

const CAPTIONS = {
  agents: 'Claude Code, Codex and Copilot\nin one app',
  steer: 'Watch it work\nand steer it mid-turn',
  talk: 'Your agents can\nmessage each other',
  sleep: 'Idle chats sleep, and wake\nwith the servers they ran',
  restart: 'Restart your PC and\nyour chats come back',
  end: ''
}
const W = 700, H = 900 // the window: narrow, so a part of it fills a phone
// node scripts/reel.mjs --again makes the videos once more from the last recording, without recording it again
const again = process.argv.includes('--again') && JSON.parse(fs.readFileSync(path.resolve('out/media/reel-shots.json'), 'utf8'))

const DRIVE = 'W:', media = path.resolve('out/media'), home = again ? null : newHome(), disk = again ? null : path.join(home, 'disk'), frames = again ? again.frames : path.join(home, 'frames')
const shots = again ? again.shots : []
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
if (!again) {
if (fs.existsSync(`${DRIVE}/`)) throw new Error(`${DRIVE} is in use`)
fs.mkdirSync(disk); fs.mkdirSync(frames); execFileSync('subst', [DRIVE, disk])
const at = (...p) => path.join(`${DRIVE}\\`, ...p)
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { stdio: 'pipe' })

// ---- projects
const shop = at('storefront'), orders = at('orders-api'), notes = at('field-notes')
put(path.join(shop, 'src/cart/total.ts'), `import type { Line } from './types'\n\nexport function total(lines: Line[]) {\n  return lines.reduce((sum, l) => sum + Math.round(l.price * l.count * 100) / 100, 0)\n}\n`)
put(path.join(shop, 'src/checkout/summary.tsx'), 'export const Summary = () => null\n')
put(path.join(shop, 'README.md'), '# Storefront\n\n## Prices\n')
put(path.join(shop, 'package.json'), JSON.stringify({ name: 'storefront', scripts: { preview: 'vite preview', test: 'vitest run' } }, null, 2))
put(path.join(orders, 'src/orders/total.ts'), 'export const total = () => 0\n')
put(path.join(notes, 'README.md'), '# Field notes\n')
for (const [d, b] of [[shop, 'fix/cart-rounding'], [orders, 'main'], [notes, 'main']]) { git(d, 'init', '-q', '-b', b); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'Start') }

const agent = path.resolve('scripts/demo-agent.mjs')
for (const a of ['claude', 'codex']) put(path.join(disk, `bin/${a}.cmd`), `@"${process.execPath}" "${agent}" ${a} %*\r\n`)
put(path.join(disk, 'bin/copilot.cmd'), `@"${process.execPath}" "%~dp0copilot.mjs"\r\n`)
put(path.join(disk, 'bin/copilot.mjs'), `process.stdout.write('\\x1b]0;Sort notes by season\\x07> Sort the notes by season\\r\\n\\r\\n● Sorting notes into spring, summer, autumn and winter\\r\\n');setInterval(()=>{},1000)`)
const claudeDir = path.join(home, 'c')
put(path.join(claudeDir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'sam@work.example' } })); fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true })
put(path.join(home, 'ssh_config'), '') // none of this PC's own servers in the pictures
Object.assign(process.env, { SHELLBAY_SSH_CONFIG: path.join(home, 'ssh_config'), SHELLBAY_ENGINE: '1', SHELLBAY_HISTORY: '1', SHELLBAY_SLEEP_MS: '45000', CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'x'), COPILOT_HOME: path.join(home, 'p') })

// ---- the recording: shots of frames, each frame kept with when it was taken, and each shot with its caption and the part of the window it shows
let p, rolling = false, stopped = false, win = { w: W, h: H }
// the video's clock, which stops while the script waits for something, so the wait is not in the video
let skipped = 0, heldAt = 0
const now = () => Date.now() - skipped
const hold = () => { rolling = false; heldAt = Date.now() }
const go = () => { skipped += Date.now() - heldAt; rolling = true }
const recorder = (async () => {
  for (;;) {
    if (stopped) return
    const s = shots.at(-1)
    if (!rolling || !p || !s) { await sleep(15); continue }
    const t = now()
    try { const data = (await p.send('Page.captureScreenshot', { format: 'jpeg', quality: 92 })).data; if (rolling && s === shots.at(-1) && data) { const f = path.join(frames, `${shots.length}-${String(s.frames.length).padStart(4, '0')}.jpg`); fs.writeFileSync(f, Buffer.from(data, 'base64')); s.frames.push([f, t]) } } catch { await sleep(50) }
  }
})()
// a shot that ends zoomed in pulls back out to the whole window first, so the next shot, which opens on it, follows on smoothly
const cut = async () => {
  const s = shots.at(-1)
  if (s?.keys?.at(-1)?.crop) { s.keys.push({ t: now() - s.start, crop: null }); await sleep(1400) }
  rolling = false; await sleep(200)
}

let app = await launch(home)
try {
  const q = JSON.stringify
  const size = (w, h) => { win = { w, h }; return p.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false }) }
  const attach = async () => { p = await app.page(); await size(W, H) }
  await attach()
  await until('the window', async () => /Start a session/.test(await p.text()))
  const start = (command, cwd, title) => p.eval(`const s=await bay.ask('create',${q({ command, cwd })});await bay.ask('rename',{id:s.id,title:${q(title)}});return s.id`)
  const open = (id) => p.eval(`document.querySelector('[data-session=${q(id)}]').click()`)
  const ready = () => until('the chat', () => p.eval(`return !!document.querySelector('.composer textarea:not([disabled])')`), 30_000)
  const write = (text) => p.eval(`const t=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${q(text)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus()`)
  const type = async (text) => { for (let i = 1; i <= text.length; i += 3) { await write(text.slice(0, i)); await sleep(22) } await write(text) }
  const page = () => p.eval(`return document.querySelector('.reading-view')?.innerText ?? ''`)
  const row = (id) => p.eval(`return document.querySelector('[data-session=${q(id)}]')?.innerText ?? ''`)
  const tell = async (id, text) => { await open(id); await ready(); await write(text); await p.key('Enter') }
  // the parts of the window a shot can show, measured as it starts
  const box = (sel) => p.eval(`const e=${sel};if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height}`)
  const parts = {
    list: async () => { const n = await box(`document.querySelector('nav')`); return { x: 0, y: n.y - 6, w: n.w + 4, h: Math.min(n.h + 6, 470) } },
    // the newest of the chat, with the box you write in
    chat: async () => { const c = await box(`[...document.querySelector('.app').children].find((e)=>e.contains(document.querySelector('.composer, .reading-view')))`); const h = Math.round(c.w / 0.86); return { x: c.x, y: H - h, w: c.w, h } },
    // the newest part of the chat: what was written last, wherever it is in the column
    news: async () => {
      const c = await box(`[...document.querySelector('.app').children].find((e)=>e.contains(document.querySelector('.composer, .reading-view')))`), h = Math.round(c.w / 0.86)
      const end = await p.eval(`let m=0;for(const k of document.querySelectorAll('.reading-view article, .reading-view .went, .reading-view details, .reading-view .at-work, .reading-view .draft')){const r=k.getBoundingClientRect();if(r.height&&r.bottom>m&&r.bottom<innerHeight)m=r.bottom}return m`)
      return { x: c.x, y: Math.round(Math.min(Math.max(end + 170 - h, c.y), H - h)), w: c.w, h }
    },
    // the middle of the chat, where a message from another chat lands
    middle: async () => { const c = await box(`[...document.querySelector('.app').children].find((e)=>e.contains(document.querySelector('.composer, .reading-view')))`); const h = Math.round(c.w / 0.86); return { x: c.x, y: 130, w: c.w, h } },
    top: async () => { const c = await box(`[...document.querySelector('.app').children].find((e)=>e.contains(document.querySelector('.composer, .reading-view')))`); return { x: c.x, y: c.y, w: c.w, h: Math.round(c.w / 0.86) } },
    all: async () => ({ x: 0, y: 0, w: 540, h: 960 })
  }
  // each shot opens on the whole window and zooms into its part, so it is plain where in the app it is
  const shoot = async (caption, part, more = {}) => { shots.push({ caption, crop: await parts[part](), window: { ...win }, frames: [], keys: [], start: now(), ...more }); rolling = true }
  // the camera: it moves to a part of the window, or back to the whole of it, when the shot gets there
  let following = null
  const unfollow = () => { clearInterval(following); following = null }
  const focus = async (part) => { unfollow(); const s = shots.at(-1); s.keys.push({ t: now() - s.start, crop: part ? await parts[part]() : null }) }
  // the camera keeps up with a part that moves, such as the newest of the chat as it grows
  const follow = async (part) => {
    await focus(part)
    // it only ever moves down, as the chat grows, and only once what is new is about to leave the picture
    following = setInterval(async () => { const s = shots.at(-1), c = await parts[part]().catch(() => null), last = s.keys.at(-1)?.crop; if (c && following && last && c.y > last.y + 90) s.keys.push({ t: now() - s.start, crop: c }) }, 700)
  }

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
  const cart = await start('W:\\bin\\claude.cmd', shop, 'Fix cart rounding')
  await open(cart); await ready()
  // the list with only its chats, and no side panel
  await p.eval(`document.querySelector('.turn-menu[aria-label="Make the menu small"]')?.click();document.querySelector('.files [aria-label="Close"], .files button.close')?.click()`)
  await p.eval(`if(document.querySelector('.files'))document.querySelector('[aria-label="Files"]')?.click()`)
  await sleep(1500)

  await shoot('agents', 'list'); await sleep(1600); await focus('list'); await sleep(3400); await cut()

  await shoot('steer', 'chat'); await sleep(1200); await focus('chat'); await sleep(700)
  await type('The cart total is a cent off on some orders. Find out why and fix it.')
  await sleep(300); await p.key('Enter'); await sleep(900); await follow('news')
  await until('the tests', async () => /npm test/.test(await page()), 30_000)
  await type('Also check the checkout page')
  await sleep(250); await p.key('Enter')
  await until('the answer', async () => /I asked the orders chat/.test(await page()), 60_000)
  await sleep(2600); await focus(null); await sleep(1400); await cut()

  await until('the two joined', async () => /Talking with/.test(await row(cart)), 15_000).catch(() => {})
  await shoot('talk', 'list'); await sleep(1000); await focus('list'); await sleep(3000); await cut()
  await open(ordersChat); await sleep(300)
  await until('Codex done', async () => /14 orders tests pass/.test(await page()), 30_000)
  await shoot('talk', 'middle'); await sleep(1000); await focus('middle'); await sleep(4200); await cut()

  await open(cart)
  await until('the preview chat asleep', async () => /Asleep/.test(await row(preview)), 120_000)
  await shoot('sleep', 'list'); await sleep(1000); await focus('list'); await sleep(2600)
  await open(preview)
  await until('it awake', async () => !/Asleep/.test(await row(preview)), 30_000)
  await until('its server back', async () => /4173/.test(await p.eval(`return document.querySelector('nav')?.innerText ?? ''`)), 20_000).catch(() => {})
  await sleep(2600); await cut()

  // the window, then a card while it restarts, then the window again with its chats
  await shoot('restart', 'list'); await sleep(1200)
  await p.eval(`document.body.innerHTML='<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#0b1217;color:#e8eef2;font:600 44px Segoe UI,sans-serif">The PC restarts</div>'`)
  await sleep(1400); hold()
  // as a restart does: the keeper and every program it runs stop without warning
  const keeper = JSON.parse(fs.readFileSync(path.join(home, 'keeper.json'), 'utf8')).pid
  // the keeper goes first, as at a power cut: killed child first, it would write down that each chat ended
  const below = execFileSync('powershell', ['-NoProfile', '-Command', `$all = Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId; $out = @(); $next = @(${keeper}); while ($next.Count) { $kids = @($all | ? { $next -contains $_.ParentProcessId } | % { $_.ProcessId }); $out += $kids; $next = $kids }; $out -join ' '`], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean)
  for (const pid of [String(keeper), ...below]) { try { execFileSync('taskkill', ['/PID', pid, '/F'], { stdio: 'ignore' }) } catch { /* already gone */ } }
  app.killTree(); p = null
  await sleep(1500)
  app = await launch(home); await attach()
  // it asks whether to reopen them, or reopens them itself when one was on screen
  await until('the chats back', async () => /Reopen what you had open|Fix cart rounding/.test(await p.text()), 60_000)
  await sleep(800); go()
  if (/Reopen what you had open/.test(await p.text())) {
    await sleep(800); await focus('top'); await sleep(2000)
    await p.eval(`[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Reopen all')?.click()`)
    await sleep(1200); await focus(null); await sleep(800)
  } else await sleep(1000)
  await focus('list'); await sleep(3400); await cut()

  // the end card, at the phone's own size
  await size(540, 960)
  await p.eval(`document.body.innerHTML='<div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:#14212a;color:#e8eef2;font-family:Segoe UI,sans-serif;text-align:center"><div style="font-size:76px;font-weight:600;letter-spacing:-1px">shellBay</div><div style="font-size:26px;color:#a9bac4">Free and open source for Windows</div><div style="font-size:22px;color:#8cc8f5;margin-top:8px">github.com/mattgauzza/shellBay</div></div>'`)
  await sleep(300); await shoot('end', 'all', { zoom: false }); await sleep(3000); await cut()
} catch (e) {
  if (p) await p.shot(path.resolve('out/media/reel-failed.png')).catch(() => {})
  throw e
} finally {
  stopped = true; await recorder
  await endKeeper(home).catch(() => {})
  app.killTree()
  execFileSync('subst', [DRIVE, '/d'])
}
}

// ---- the videos
fs.mkdirSync(media, { recursive: true })
put(path.join(media, 'reel-shots.json'), JSON.stringify({ frames, shots }))
const FONT = 'C\\:/Windows/Fonts/seguisb.ttf', BG = '0x14212a'
const ff = (...a) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit' })
const list = (s, i) => { const f = s.frames, file = path.join(frames, `shot${i}.txt`); put(file, f.map(([x, t], k) => `file '${x.replaceAll('\\', '/')}'\nduration ${(((f[k + 1]?.[1] ?? t + 100) - t) / 1000).toFixed(3)}`).join('\n') + `\nfile '${f.at(-1)[0].replaceAll('\\', '/')}'\n`); return file }
// one drawtext a line, as a line break draws as a box. The lines are centred in the band above the picture
const captions = (key, size, top, band) => {
  const lines = CAPTIONS[key].split('\n').filter(Boolean), gap = Math.round(size * 1.28), first = top + Math.round((band - gap * lines.length) / 2 + (gap - size) / 2)
  return lines.map((l, i) => { const f = path.join(frames, `cap-${key}-${i}.txt`); put(f, l); return `,drawtext=fontfile='${FONT}':textfile='${f.replaceAll('\\', '/').replace(':', '\\:')}':fontcolor=0xffffff:fontsize=${size}:x=(w-text_w)/2:y=${first + i * gap}` }).join('')
}
// the picture fills a box below the caption; the end card fills the whole frame
const FORMATS = {
  'reel-9x16.mp4': { w: 1080, h: 1920, box: { w: 1000, h: 1160, y: 470 }, cap: { size: 70, top: 170, band: 280 } },
  'reel-4x5.mp4': { w: 1080, h: 1350, box: { w: 1000, h: 900, y: 400 }, cap: { size: 60, top: 60, band: 320 } }
}
for (const [name, f] of Object.entries(FORMATS)) {
  const parts = shots.filter((s) => s.frames.length).map((s, i) => {
    const out = path.join(frames, `${name}-${i}.mp4`), moving = path.join(frames, `${name}-${i}-box.mp4`), full = s.caption === 'end', json = path.join(frames, `shot-${i}.json`)
    put(json, JSON.stringify(s))
    const [bw, bh] = full ? [f.w, f.h] : [f.box.w, f.box.h]
    execFileSync('python', [path.resolve('scripts/reel-zoom.py'), json, String(bw), String(bh), moving], { stdio: 'inherit' })
    const fit = full ? 'null' : `pad=${f.w}:${f.h}:(ow-iw)/2:${f.box.y}:${BG}${captions(s.caption, f.cap.size, f.cap.top, f.cap.band)}`
    ff('-i', moving, '-vf', fit, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', out)
    return out
  })
  const l = path.join(frames, `${name}.txt`); put(l, parts.map((x) => `file '${x.replaceAll('\\', '/')}'`).join('\n'))
  ff('-f', 'concat', '-safe', '0', '-i', l, '-c', 'copy', '-movflags', '+faststart', path.join(media, name))
}
console.log(shots.map((s, i) => `shot ${i + 1} (${s.caption}): ${s.frames.length} frames, ${s.frames.length ? ((s.frames.at(-1)[1] - s.frames[0][1]) / 1000).toFixed(1) : 0} s, crop ${JSON.stringify(s.crop)}`).join('\n'))
