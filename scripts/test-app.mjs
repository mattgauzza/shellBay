// Runs the tests that open shellBay's window: every file in test/app that has tests, a few at a time.
// Names given after it run only those files: npm run test:app -- browser typing
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const dir = path.join(import.meta.dirname, '../test/app')
// these need an account or are for measuring by hand
const BY_HAND = ['aal-subscription.mjs', 'measure.mjs', 'real.manual.mjs']
const only = process.argv.slice(2).map((n) => n.replace(/\.mjs$/, '') + '.mjs')
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && !BY_HAND.includes(f) && /^test\(/m.test(fs.readFileSync(path.join(dir, f), 'utf8')))
const missing = only.filter((f) => !files.includes(f))
if (missing.length) { console.error(`No window tests called ${missing.join(', ')}`); process.exit(1) }
const run = spawnSync(process.execPath, ['--test', '--test-force-exit', `--test-concurrency=${process.env.AT_ONCE ?? 4}`, '--test-timeout=600000', ...(only.length ? only : files).map((f) => path.join(dir, f))], { stdio: 'inherit' })
process.exit(run.status ?? 1)
