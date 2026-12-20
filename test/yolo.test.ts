import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withYolo } from '../ui/yolo.ts'

test('acting without asking is added to the command once, and taken out again', () => {
  assert.equal(withYolo('claude --model opus', 'claude', true), 'claude --model opus --permission-mode bypassPermissions')
  assert.equal(withYolo(withYolo('claude', 'claude', true), 'claude', true), 'claude --permission-mode bypassPermissions')
  assert.equal(withYolo('claude --permission-mode bypassPermissions', 'claude', false), 'claude')
  assert.equal(withYolo('codex', 'codex', true), 'codex --dangerously-bypass-approvals-and-sandbox')
  assert.equal(withYolo('copilot', 'copilot', true), 'copilot', 'only agents that have it')
})
