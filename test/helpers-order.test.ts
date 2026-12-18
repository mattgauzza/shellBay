import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Helper } from '../shared/bridge.ts'
import { nested } from '../ui/nested.ts'

const h = (id: string, state: Helper['state'], at: number, parent: string | null = null): Helper => ({ id, parent, title: id, kind: 'general-purpose', model: '', state, began: 0, at, doing: '' })

test('working agents come first, then the ones that finished last', () => {
  const rows = nested([h('old', 'done', 1), h('newer', 'done', 5), h('busy', 'working', 2), h('stopped', 'stopped', 3), h('kid', 'done', 9, 'old'), h('kid2', 'working', 1, 'old')])
  assert.deepEqual(rows.map((r) => `${'  '.repeat(r.depth)}${r.id}`), ['busy', 'newer', 'stopped', 'old', '  kid2', '  kid'])
})
