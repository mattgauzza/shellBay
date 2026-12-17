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
