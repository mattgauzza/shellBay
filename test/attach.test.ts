import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attach, attachQuote, partsOf, quotesIn, stillIn, wordsOf, type Attached } from '../ui/attach.ts'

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
test('A quote stands as a tag while it is written, and its whole text goes under the message', () => {
  const all: Attached[] = [attach('C:/p/1.png', [])]
  all.push(attachQuote('It runs on HighLevel.\nSo there is an API.', all))
  all.push(attachQuote('The estimate is 40 hours.', all))
  assert.deepEqual(all.slice(1).map((a) => a.tag), ['[quote 1]', '[quote 2]'])
  const sent = partsOf('[image 1] is [quote 1] still true? Compare with [quote 2]', all, (p) => p, true)
  assert.deepEqual(sent, [{ picture: 'C:/p/1.png' }, { text: ' is [quote 1] still true? Compare with [quote 2]\n\n[quote 1] is from your earlier reply:\n"""\nIt runs on HighLevel.\nSo there is an API.\n"""\n\n[quote 2] is from your earlier reply:\n"""\nThe estimate is 40 hours.\n"""' }])
  // a quote whose tag was taken out is not sent
  assert.ok(!(partsOf('only [quote 2]', all, (p) => p, true)[0] as { text: string }).text.includes('HighLevel'))
  // read back from the chat, the quotes are apart from what was said
  assert.deepEqual(quotesIn((sent[1] as { text: string }).text.trim()), { said: 'is [quote 1] still true? Compare with [quote 2]', quotes: [{ tag: '[quote 1]', text: 'It runs on HighLevel.\nSo there is an API.' }, { tag: '[quote 2]', text: 'The estimate is 40 hours.' }] })
  assert.deepEqual(quotesIn('no quotes here'), { said: 'no quotes here', quotes: [] })
})
