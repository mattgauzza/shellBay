import { test } from 'node:test'
import assert from 'node:assert/strict'
import { soFar } from '../ui/turn.ts'

const step = (tool: string, done = true, failed = false) => ({ n: tool + Math.random(), tool, about: 'x', done, failed })

test('a long turn says what it has done so far, by kind', () => {
  assert.equal(soFar([]), '')
  assert.equal(soFar([step('Bash'), step('PowerShell'), step('Read'), step('Edit'), step('Edit'), step('Grep')]), 'Ran 2 commands, read 1 file, edited 2 files, searched 1 time')
  assert.equal(soFar([step('Bash', true, true), step('Bash')]), 'Ran 2 commands, 1 failed')
  assert.equal(soFar([step('mcp__x__y')]), 'Took 1 other step')
})
