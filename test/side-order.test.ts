import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrange, moved, type SideOrder } from '../ui/sideOrder.ts'

const p = (name: string) => ({ key: name.toLowerCase(), name })
const latest = [p('shop'), p('Apps'), p('lattice'), p('xpai')]
const base: SideOrder = { mode: 'activity', pinned: [], order: [], groups: [], member: {} }
const names = (o: SideOrder) => arrange(latest, o).map((s) => `${s.name ?? '-'}: ${s.places.map((x) => x.name).join(' ')}`)

test('each way of ordering the projects, with pinned ones on top', () => {
  assert.deepEqual(names(base), ['-: shop Apps lattice xpai'])
  assert.deepEqual(names({ ...base, pinned: ['xpai'] }), ['-: xpai', '-: shop Apps lattice'])
  assert.deepEqual(names({ ...base, mode: 'name' }), ['-: Apps lattice shop xpai'], 'A to Z ignores capitals')
  assert.deepEqual(names({ ...base, mode: 'yours', order: ['lattice', 'shop', 'xpai'] }), ['-: Apps lattice shop xpai'], 'one never placed comes first')
  const groups = { ...base, mode: 'groups' as const, groups: [{ id: 'a', name: 'Clients' }, { id: 'b', name: 'Empty' }], member: { shop: 'a', xpai: 'a', apps: 'gone' } }
  assert.deepEqual(names(groups), ['Clients: shop xpai', 'Empty: ', 'Other projects: Apps lattice'], 'a deleted group lets its projects go')
})

test('a project dragged before another keeps the rest as they were seen', () => {
  assert.deepEqual(moved(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b'])
  assert.deepEqual(moved(['a', 'b', 'c'], 'a', null), ['b', 'c', 'a'])
})
