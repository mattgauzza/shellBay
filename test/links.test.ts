import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findFiles, wholeFile } from '../ui/links.ts'

test('a file whose name starts with a dot is found', () => {
  assert.deepEqual(findFiles('see M:\\Projects\\shop\\.env.local now').map((f) => f.text), ['M:\\Projects\\shop\\.env.local'])
  assert.deepEqual(findFiles('in .env.local and ./.env').map((f) => f.text), ['.env.local', './.env'])
})

test('code that is one file, and nothing else, can be opened', () => {
  for (const t of ['M:\\Projects\\shop\\.env.local', '.env.local', 'src/cart.ts', 'ui/App.tsx:12', 'C:/x/y.md']) assert.equal(wholeFile(t), true, t)
  for (const t of ['TYPESAFE_API_KEY=x', 'npm test', 'cart.total', 'a.then()', 'https://x.com/a.js', 'see src/cart.ts', '']) assert.equal(wholeFile(t), false, t)
})
