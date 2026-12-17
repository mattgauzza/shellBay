// The page has the same bay as the app. This writes it as plain JavaScript: node scripts/sea.mjs
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const root = new URL('..', import.meta.url)
const code = stripTypeScriptTypes(fs.readFileSync(new URL('ui/sea.ts', root), 'utf8')).replace(/[ \t]+$/gm, '')
fs.writeFileSync(new URL('site/sea.js', root), `// Made from ui/sea.ts by scripts/sea.mjs\n${code}`)
