// Writes latest.json, which installed copies read to find a newer version. The signature is checked against the key in app/tauri.conf.json.
import fs from 'node:fs'
import path from 'node:path'

const tag = process.argv[2], dir = 'app/target/release/bundle/nsis', { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
if (tag !== `v${version}`) throw new Error(`The tag is ${tag}, but package.json says ${version}`)
const name = `shellBay_${version}_x64-setup.exe`
fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({
  version, pub_date: new Date().toISOString(),
  platforms: { 'windows-x86_64': { signature: fs.readFileSync(path.join(dir, `${name}.sig`), 'utf8'), url: `https://github.com/mattgauzza/shellBay/releases/download/${tag}/${name}` } }
}, null, 2))
