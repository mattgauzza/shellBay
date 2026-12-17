import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workingSince } from '../ui/turn.ts'

test('how long an agent works is counted from what it was told, never from when its session began', () => {
  const said = [{ who: 'you', text: 'a', at: 100 }, { who: 'agent', text: 'b', at: 200 }, { who: 'you', text: 'c', at: 300 }, { who: 'ran', text: 'd', at: 400 }] as const
  assert.equal(workingSince([...said]), 300)
  assert.equal(workingSince([...said], 250), 300)
  assert.equal(workingSince([...said], 500), 500, 'it went on by itself later')
  assert.equal(workingSince([...said], undefined, 600), 600)
  assert.equal(workingSince([]), null)
})

test('a message that long work pushed out of the part of the chat that is read still counts', async () => {
  const { lastTold } = await import('../ui/turn.ts')
  const asked = lastTold(null, [{ who: 'you', text: 'send it', at: 300 }, { who: 'ran', text: 'x', at: 310 }])
  assert.equal(asked?.at, 300)
  const later = Array.from({ length: 40 }, (_, i) => ({ who: 'ran' as const, text: `step ${i}`, at: 400 + i }))
  assert.equal(lastTold(asked, later)?.at, 300, 'forty steps later, the message is still what the work began with')
  assert.equal(lastTold(asked, [{ who: 'you', text: 'more', at: 500 }])?.at, 500)
})
