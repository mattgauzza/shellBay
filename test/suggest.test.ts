import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modeOf, pageOf, printedAfter } from '../ui/agentScreen.ts'
import { asking, fitting, named } from '../ui/suggest.ts'

const RULE = '─'.repeat(40), screen = (text: string) => ({ rows: text.split('\n').map((t) => ({ text: t, bright: t })), x: 0, y: 0, cols: 100 })

test('What is typed before the cursor asks for suggestions', () => {
  const of = (draft: string, agent: 'claude' | 'codex' = 'claude', at = draft.length) => { const a = asking(agent, draft, at); return a && [a.what, a.text, a.from] }
  assert.deepEqual(of('/us'), ['/', 'us', 0])
  assert.deepEqual(of('see @src/ca'), ['@', 'src/ca', 4])
  assert.deepEqual(of('@a and more', 'claude', 2), ['@', 'a', 0])
  for (const t of ['a /us', '/usage now', 'me@home.example', 'it costs $5', 'hello']) assert.equal(of(t), null, t)
  assert.deepEqual(of('use $bra', 'codex'), ['$', 'bra', 4])
  assert.deepEqual([named('claude', 'a b.ts'), named('codex', 'a.ts')], ['@"a b.ts"', 'a.ts'])
})
test('What begins with it comes first', () => {
  const all = ['code-review', 'vercel:review', 'resume', 'review', 'preview'].map((name) => ({ name, about: name === 'resume' ? 'Review an old chat' : '' }))
  assert.deepEqual(fitting(all, 'review').map((o) => o.name), ['review', 'code-review', 'vercel:review', 'preview', 'resume'])
})
test('A page, a mode and what a command printed are found on the screen', () => {
  assert.equal(pageOf(screen(`old talk\n${RULE}\n\n  Usage\n    42%\n\n\n\n  esc to close\n`)), 'Usage\n  42%\n\nesc to close')
  assert.equal(pageOf(screen('  >_ OpenAI Codex\n\n\n  Session status\n\n  Model: x')), 'Session status\n\nModel: x')
  assert.equal(pageOf(screen('\n\n')), null)
  assert.deepEqual([`> \n${RULE}\n  ⏸ manual mode on · ? for shortcuts\n\n`, '⏵⏵ accept edits on (shift+tab to cycle)', 'turn the light on'].map((t) => modeOf(screen(t))), ['manual', 'accept edits', null])
  assert.equal(printedAfter(['> /context', 'old', '> /context', '  ⎿  12% used', '     more', RULE, '> ', RULE, '  ? for shortcuts'], '/context'), '12% used\nmore')
  assert.equal(printedAfter([RULE, '> ', RULE], '/context'), '')
})
