// Makes resources/icon.ico and tray.ico from the SVGs, with Edge out of sight: node scripts/icons.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', SOURCE = { 256: '', 128: '', 64: '-mid', 48: '-small', 32: '-small', 24: '-small', 20: '-small', 16: '-small' }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shellbay-icons-')), page = path.join(tmp, 'icons.html')
const svgs = Object.entries(SOURCE).map(([size, kind]) => [size, fs.readFileSync(`resources/shellbay-slate${kind}.svg`, 'base64')])
fs.writeFileSync(page, `<pre></pre><script type=module>const out={};for(const [s,b] of ${JSON.stringify(svgs)}){const i=new Image;i.src='data:image/svg+xml;base64,'+b;await i.decode();const c=document.createElement('canvas');c.width=c.height=s;const x=c.getContext('2d');x.imageSmoothingQuality='high';x.drawImage(i,0,0,s,s);out[s]=c.toDataURL('image/png').split(',')[1]}document.querySelector('pre').textContent=JSON.stringify(out)</script>`)
const dom = execFileSync(EDGE, ['--headless=new', `--user-data-dir=${path.join(tmp, 'edge')}`, '--no-first-run', '--virtual-time-budget=10000', '--dump-dom', `file:///${page.replaceAll('\\', '/')}`], { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
const png = Object.fromEntries(Object.entries(JSON.parse(dom.match(/<pre>(.+?)<\/pre>/s)[1])).map(([s, b]) => [s, Buffer.from(b, 'base64')]))
const ico = (sizes) => {
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4)
  let at = head.length
  sizes.forEach((s, i) => {
    const o = 6 + 16 * i
    head[o] = head[o + 1] = s % 256
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(png[s].length, o + 8); head.writeUInt32LE(at, o + 12)
    at += png[s].length
  })
  return Buffer.concat([head, ...sizes.map((s) => png[s])])
}
fs.writeFileSync('resources/icon.ico', ico([256, 128, 64, 48, 32, 24, 20, 16]))
fs.writeFileSync('resources/tray.ico', ico([32, 24, 20, 16]))
