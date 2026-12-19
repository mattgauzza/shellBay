import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changeVerb, counted, diffLines, rowsOf } from '../ui/diff.ts'

test('an edit shows the lines it took out and put in, with a few around them', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nB\nc'), [{ k: ' ', t: 'a' }, { k: '-', t: 'b' }, { k: '+', t: 'B' }, { k: ' ', t: 'c' }])
  const long = Array.from({ length: 20 }, (_, i) => `line ${i}`), changed = long.map((l, i) => (i === 10 ? 'new' : l))
  const rows = rowsOf({ edits: [{ old: long.join('\n'), new: changed.join('\n'), all: false }] })
  assert.deepEqual(rows.map((r) => r.k).join(''), '~   -+   ~', 'lines far from the change are left out')
  assert.deepEqual(counted(rows), { added: 1, removed: 1 })
})

test('a patch and a new file show as they are', () => {
  assert.deepEqual(rowsOf({ kind: 'update', patch: '@@ fn a\n x\n-y\n+z\n' }), [{ k: '~', t: 'fn a' }, { k: ' ', t: 'x' }, { k: '-', t: 'y' }, { k: '+', t: 'z' }])
  assert.deepEqual(rowsOf({ whole: 'a\nb\n', created: true }).map((r) => r.k + r.t), ['+a', '+b'])
  assert.deepEqual([changeVerb({ whole: 'x', created: true }), changeVerb({ whole: 'x' }), changeVerb({ kind: 'delete', patch: '' }), changeVerb({ edits: [] })], ['Created', 'Wrote', 'Deleted', 'Edited'])
})
