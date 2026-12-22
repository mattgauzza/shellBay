import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STATES, STATUSES } from '../ui/states.ts'

test('every state of a session is in one part of the list by state', () => {
  for (const s of STATUSES) assert.equal(STATES.filter(([, has]) => has(s)).length, 1, s)
})

test('a state from a newer keeper reads as ended, not as nothing', async () => {
  // the list's store listens to the keeper through the window, which is not here
  ;(globalThis as any).bay = new Proxy({}, { get: () => () => Promise.resolve() })
  const { statusText } = await import('../ui/store.ts')
  assert.equal(statusText({ status: 'resting', endedAt: 1 } as any), 'Ended')
  assert.equal(statusText({ status: 'asleep', endedAt: 1 } as any), 'Asleep')
})
