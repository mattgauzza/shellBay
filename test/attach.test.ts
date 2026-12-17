import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attach, partsOf, stillIn, wordsOf, type Attached } from '../ui/attach.ts'

test('Each file gets a tag by what it is, numbered by kind', () => {
  const all: Attached[] = []
  for (const f of ['C:/a/shot.PNG', 'C:/a/b.png', 'C:/a/sales.csv', 'C:/a/notes', 'C:/a/c.jpeg']) all.push(attach(f, all))
  assert.deepEqual(all.map((a) => a.tag), ['[image 1]', '[image 2]', '[csv 1]', '[file 1]', '[image 3]'])
  assert.deepEqual(stillIn('see [image 2] and [csv 1]', all).map((a) => a.tag), ['[image 2]', '[csv 1]'])
})
test('Pictures go on their own, other files are named in the words', () => {
  const all: Attached[] = [{ tag: '[image 1]', path: 'C:/p/1.png', picture: true }, { tag: '[image 2]', path: 'C:/p/2.png', picture: true }, { tag: '[pdf 1]', path: 'C:/my files/a.pdf', picture: false }]
  const name = (p: string) => (/\s/.test(p) ? `"${p}"` : p)
  assert.deepEqual(partsOf('[image 1] [image 2] what is wrong here, compare with [pdf 1] and [csv 9]', all, name, true), [
    { picture: 'C:/p/1.png' }, { picture: 'C:/p/2.png' }, { text: ' what is wrong here, compare with "C:/my files/a.pdf" and [csv 9]' }])
  assert.deepEqual(partsOf('look [image 1]', all, name, false), [{ text: 'look C:/p/1.png' }])
  assert.deepEqual(wordsOf('[image 1] what is wrong here [pdf 1] now'), ['what is wrong here', 'now'])
})
