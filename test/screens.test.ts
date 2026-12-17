import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { boxOf, questionOf, type Screen } from '../ui/agentScreen.ts'

// Screens of the real agents, made with test/live/screens.ts. What they draw dim is in braces.
const agents = ['claude', 'codex', 'copilot'] as const
const of = (agent: string): Record<string, Screen> => Object.fromEntries(Object.entries<any>(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'screens', `${agent}.json`), 'utf8'))).map(([k, s]) => [k, { x: s.x, y: s.y, cols: 110, rows: s.rows.map((r: string) => ({ text: r.replace(/[{}]/g, ''), bright: r.replace(/\{([^}]*)\}/g, (_, t) => ' '.repeat(t.length)) })) }]))

test('a message is only sent when the agent listens, and a question never counts as listening', () => {
  const box = Object.fromEntries(agents.map((a) => [a, Object.fromEntries(Object.entries(of(a)).map(([k, s]) => [k, boxOf(a, s)]))]))
  assert.deepEqual(box.claude, { 'at start': '', 'two lines in the box': '1. one line\nand another', '/model pasted': '/model', '/model sent': null, working: null, asking: null, 'after Esc': '', 'two questions': null, 'the second one': null })
  assert.deepEqual(box.codex, { 'at start': '', 'two lines in the box': '1. one line\nand another', '/model pasted': '/model', '/model sent': null, working: '', asking: null, 'after Esc': '' })
  assert.deepEqual(box.copilot, { 'at start': null, 'trusted for this session': '', 'two lines in the box': '1. one line\nand another', '/model sent': null, working: '', asking: null, 'after Esc': '' })
})

test('a question is read with its choices', () => {
  const q = (a: (typeof agents)[number], k: string) => questionOf(a, of(a)[k])!
  const claude = q('claude', 'asking')
  assert.deepEqual(claude.choices.map((c) => c.label), ['Yes', 'Yes, and don’t ask again for: node *', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No'])
  assert.deepEqual([claude.about[0], claude.about.at(-1), claude.at, claude.many], ['Bash command', 'Do you want to proceed?', 0, false])
  assert.ok(claude.about.includes(`node -e "require('fs').writeFileSync('../shellbay-live-probe.txt','ok')"`))
  const fruit = q('claude', 'two questions')
  assert.deepEqual(fruit.choices, [{ number: '1', label: 'Apple', more: 'Choose apple' }, { number: '2', label: 'Pear', more: 'Choose pear' }, { number: '3', label: 'Type something else', more: '' }])
  assert.equal(q('claude', 'the second one').many, true)
  assert.equal(q('claude', '/model sent').at, 4)
  const codex = q('codex', 'asking')
  assert.deepEqual([codex.about[0], codex.choices.length, codex.choices[2].label], ['Would you like to run the following command?', 3, 'No, and tell Codex what to do differently (esc)'])
  assert.match(codex.choices[1].label, /shellbay-\s*live-probe\.txt','ok'\)"` \(p\)$/)
  const copilot = q('copilot', 'asking')
  assert.deepEqual([copilot.about[0], copilot.about.at(-1), copilot.choices.map((c) => c.number)], ['Write test file to parent directory', 'Do you want to run this command?', ['1', '2', '3']])
  assert.match(q('copilot', 'at start').about.join('\n'), /Confirm folder trust[\s\S]*Do you trust the files in this folder\?/)
  for (const a of agents) for (const k of ['two lines in the box', 'after Esc']) assert.equal(q(a, k), null)
})
