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

import { cutTag } from '../ui/attach.ts'
test('Backspace or Delete next to a tag takes the whole tag and what it stands for', () => {
  const all = [{ tag: '[image 1]', path: 'a.png', picture: true }, { tag: '[csv 1]', path: 'b.csv', picture: false }]
  const text = 'look [image 1] and [csv 1]'
  assert.deepEqual(cutTag(text, 14, all, true), { text: 'look  and [csv 1]', at: 5, files: [all[1]] }, 'Backspace right after it')
  assert.deepEqual(cutTag(text, 19, all, false), { text: 'look [image 1] and ', at: 19, files: [all[0]] }, 'Delete right before it')
  assert.deepEqual(cutTag(text, 8, all, true), { text: 'look  and [csv 1]', at: 5, files: [all[1]] }, 'inside it')
  assert.equal(cutTag(text, 15, all, true), null, 'a space away it is plain text')
  assert.equal(cutTag('[image 9]', 9, all, true), null, 'only tags of what is attached')
})
