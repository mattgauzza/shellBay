import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newer, outdated, nameOf } from '../ui/agentUpdates.ts'

test('an agent counts as out of date only when a later version is out', () => {
  assert.ok(newer('1.0.128', '1.0.129') && newer('2.1.9', '2.1.10'))
  assert.ok(!newer('2.1.10', '2.1.9') && !newer('1.0.0', '1.0.0') && !newer('1.0.0', '1.1.0-beta.1'))
  const one = (agent: string, version: string, latest: string | null) => ({ agent, package: `@x/${agent}`, version, latest, busy: false })
  assert.deepEqual(outdated([one('claude', '2.1.353', '2.1.353'), one('copilot', '1.0.128', '1.0.129'), one('codex', '0.179.0', null)]).map((a) => a.agent), ['copilot'])
  assert.deepEqual([nameOf('claude'), nameOf('copilot'), nameOf('cursor-agent')], ['Claude', 'Copilot', 'Cursor-agent'])
})
