import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkFiles } from '../ui/links.ts'

test('A bare file:/// address in a reply becomes a link', () => {
  assert.equal(linkFiles('- Morning guide:\nfile:///M:/Projects/x/harbA/final.png'), '- Morning guide:\n<file:///M:/Projects/x/harbA/final.png>')
  assert.equal(linkFiles('See file:///C:/a/b.png.'), 'See <file:///C:/a/b.png>.', 'not the full stop after it')
})

test('Links and code stay as they are', () => {
  for (const t of ['[it](file:///C:/a.png)', '<file:///C:/a.png>', 'Run `start file:///C:/a.png` now', '```\nfile:///C:/a.png\n```']) assert.equal(linkFiles(t), t)
})
