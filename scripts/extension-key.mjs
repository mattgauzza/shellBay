// Makes shellBay's extension key once and prints the public half and the ID it gives.
// The private half stays in the user's folder, never in the repo: the Chrome Web Store needs it (as key.pem in the first upload) to keep the ID.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const file = path.join(os.homedir(), '.shellbay-extension-key.pem')
if (!fs.existsSync(file)) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
}
const der = crypto.createPublicKey(fs.readFileSync(file)).export({ type: 'spki', format: 'der' })
const id = [...crypto.createHash('sha256').update(der).digest('hex').slice(0, 32)].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('')
console.log(JSON.stringify({ key: der.toString('base64'), id, file }))
