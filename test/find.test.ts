import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spots } from '../ui/spots.ts'

test('words are found wherever they are, whatever their case', () => {
  assert.deepEqual(spots('Round the Rounded total', 'round'), [[0, 5], [10, 15]])
  assert.deepEqual(spots('aaaa', 'aa'), [[0, 2], [2, 4]], 'one match does not overlap the next')
  assert.deepEqual(spots('anything', ''), [])
})
