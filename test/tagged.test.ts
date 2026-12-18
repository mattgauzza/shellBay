import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tagged } from '../ui/attach.ts'

test('a sent message keeps its tags as the files they stand for', () => {
  const files = [{ tag: '[image 1]', path: 'C:/a/shot.png', picture: true }, { tag: '[csv 1]', path: 'C:/a/sales.csv', picture: false }]
  assert.deepEqual(tagged('look at [image 1] and [csv 1], not [image 9]', files), [
    { text: 'look at ' }, { file: files[0] }, { text: ' and ' }, { file: files[1] }, { text: ', not [image 9]' },
  ])
  assert.deepEqual(tagged('no files', []), [{ text: 'no files' }])
})
