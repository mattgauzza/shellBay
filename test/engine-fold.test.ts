import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fold } from '../ui/engine.ts'

const EMPTY = { reply: '', steps: [], step: null, asks: [], files: [], choices: null, now: null, working: false, plan: null, failed: null }

test('the live reply is what it wrote after its last step', () => {
  const e = [{ k: 'turn' }, { k: 'text', d: 'Checking git.' }, { k: 'step', n: '1', tool: 'Bash', about: 'git --version' }, { k: 'stepEnd', n: '1', out: 'git 2', failed: false }, { k: 'text', d: 'Git 2 is installed.' }, { k: 'turnEnd', failed: null }] as const
  const s = e.reduce((x, y) => fold(x, y as any), EMPTY as any)
  assert.equal(s.reply, 'Git 2 is installed.')
  assert.equal(s.working, false)
})

test('an engine that ended leaves its reply to the saved chat', () => {
  const e = [{ k: 'turn' }, { k: 'text', d: 'Blue' }, { k: 'turnEnd', failed: null }, { k: 'exit', code: 0 }] as const
  const s = e.reduce((x, y) => fold(x, y as any), EMPTY as any)
  assert.equal(s.reply, '', 'its saved chat has it, and a message sent next does not sit above it')
})

test('the live reply goes once the saved chat ends with it, also when it wrote two messages', async () => {
  const { stillLive } = await import('../ui/engine.ts')
  assert.equal(stillLive('again\n\nNothing to record in Empirical.', 'Nothing to record in Empirical.'), false)
  assert.equal(stillLive('Blue', 'Blue'), false)
  assert.equal(stillLive('Checking the tests', 'Done earlier.'), true)
})
