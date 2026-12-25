// What the browser's address bar makes of what the person types.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { address } from '../ui/address.ts'

const GOOGLE = 'https://www.google.com/search?q='
test('an address with a scheme goes as it is', () => {
  assert.equal(address('http://127.0.0.1:5000/x', GOOGLE), 'http://127.0.0.1:5000/x')
  assert.equal(address('file:///C:/site/index.html', GOOGLE), 'file:///C:/site/index.html')
})
test('a dot and no spaces is an address, made https', () => {
  assert.equal(address('example.com', GOOGLE), 'https://example.com')
  assert.equal(address('  studio.youtube.com/channel ', GOOGLE), 'https://studio.youtube.com/channel')
  assert.equal(address('localhost:3000', GOOGLE), 'http://localhost:3000')
})
test('anything else is a search', () => {
  assert.equal(address('two words', GOOGLE), 'https://www.google.com/search?q=two+words')
  assert.equal(address('what is 1.5 km', GOOGLE), 'https://www.google.com/search?q=what+is+1.5+km')
  assert.equal(address('rust', GOOGLE), 'https://www.google.com/search?q=rust')
  assert.equal(address('a&b', GOOGLE), 'https://www.google.com/search?q=a%26b')
})
