import { test } from 'node:test'
import assert from 'node:assert/strict'
import { limitsOf } from '../ui/limits.ts'

test('a Codex chat with an engine shows the limits it reported, in the shape Claude gives them', () => {
  const l = limitsOf('codex', { five_hour: { used_percentage: 40, resets_at: 30 }, seven_day: { used_percentage: 7, resets_at: 20 } }, null, null)
  assert.deepEqual(l.map((x) => [x.name, x.used, x.resets]), [['5-hour limit', 40, 30_000], ['Weekly limit', 7, 20_000]])
})
