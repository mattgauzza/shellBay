import { test } from 'node:test'
import assert from 'node:assert/strict'
import { doingOf, type Screen } from '../ui/agentScreen.ts'

const screen = (lines: string[]): Screen => ({ x: 2, y: lines.length - 3, cols: 110, rows: lines.map((text) => ({ text, bright: text })) })
const box = ['─'.repeat(60), '> ', '─'.repeat(60), '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt']

test('what Claude is doing right now is read from its status line and the step it started', () => {
  const done = screen([
    '● Bash(cd /m/projects/weclimb-design/icon && ls -la && gdocs participants "WeClimb icon"',
    '  ⎿  total 3416',
    '     … +94 lines (ctrl+o to expand)',
    '  ⎿  Allowed by auto mode',
    '',
    '✢ Jitterbugging… (8s · ↓ 1.2k tokens · thinking)',
    '  ⎿  Tip: Send a message to steer Claude',
    ...box
  ])
  assert.deepEqual(doingOf('claude', done), { thinking: true, tokens: '1.2k tokens', step: null }, 'a step with its result is done')
  const running = screen(['● Bash(grep -rn "grain" src/)', '  ⎿  Running…', '', '✻ Brewing… (1m 3s · ↑ 4.1k tokens · esc to interrupt)', ...box])
  assert.deepEqual(doingOf('claude', running), { thinking: false, tokens: '4.1k tokens', step: { tool: 'Bash', about: 'grep -rn "grain" src/' } })
  // a running step blinks its dot: while it is dark the step is still running
  const dark = screen(['● Checking the cart.', '', '  Bash(python - <<\'EOF\')', '', '✻ Brewing… (56s · ↓ 2.8k tokens · esc to interrupt)', ...box])
  assert.deepEqual(doingOf('claude', dark), { thinking: false, tokens: '2.8k tokens', step: { tool: 'Bash', about: "python - <<'EOF'" } }, 'the dot is dark')
  assert.deepEqual(doingOf('claude', screen(['● The total is off because', '  rounding happens first (see', '  Round(x)', '', '✻ Brewing… (5s · esc to interrupt)', ...box])), { thinking: false, tokens: null, step: null }, 'words under a message are not a step')
  const reading = screen(['● Read(src/renderer/paint/engine.ts)', '', '· Thinking…', ...box])
  assert.deepEqual(doingOf('claude', reading), { thinking: true, tokens: null, step: { tool: 'Read', about: 'src/renderer/paint/engine.ts' } })
  assert.equal(doingOf('claude', screen(['● All done.', '', '✻ Churned for 3m 35s · done 9:20 PM', ...box])), null, 'nothing when it is done')
  assert.equal(doingOf('codex', running), null, "Claude's lines are not Codex's")
})

test('what Codex and Copilot are doing is read from their lines', () => {
  const codexBox = ['', '› Ask Codex to do anything', '', '  GPT-6.3-Astra medium · M:\\Projects\\weclimb · Add biter rappel to Today page']
  const codex = screen([
    '• Ran Set-Location src/Client; npm run dev -- --host 127.0.0.1 --port 5191',
    '  └ npm warn "127.0.0.1" is being parsed as a normal command line argument.',
    '',
    '• Started Set-Location src/Client; ./node_modules/.bin/tsc --noEmit',
    '',
    '• Running Set-Location src/Client; ./node_modules/.bin/eslint src/components/biters src/features/',
    '  │ today/TodayRappel.tsx src/features/today/TodayPage.tsx',
    '',
    '• Working (4m 56s • esc to interrupt) · 3 background terminals running · /ps to view · /stop to c…',
    ...codexBox
  ])
  assert.deepEqual(doingOf('codex', codex), { thinking: false, tokens: '3 background terminals running', step: { tool: 'Bash', about: 'Set-Location src/Client; ./node_modules/.bin/eslint src/components/biters src/features/today/TodayRappel.tsx src/features/today/TodayPage.tsx' } })
  const hook = screen(['› Run this', '• Working (1s • esc to interrupt) · Running hook', ...codexBox])
  assert.deepEqual(doingOf('codex', hook), { thinking: false, tokens: 'Running hook', step: null })
  const thinking = screen(['• Ran ls', '  └ a.txt', '', '• Thinking (12s • esc to interrupt)', ...codexBox])
  assert.deepEqual(doingOf('codex', thinking), { thinking: true, tokens: null, step: null }, 'a command that ran is done')
  assert.equal(doingOf('codex', screen(['• Ran ls', ...codexBox])), null, 'nothing when it is done')
  assert.deepEqual(doingOf('copilot', screen(['', ' ● Thinking ctrl+c interrupt                 Claude Haiku 4.5 · (17%)'])), { thinking: true, tokens: null, step: null })
  assert.equal(doingOf('copilot', screen(['', ' ● Working ctrl+c interrupt                 Claude Haiku 4.5 · (17%)'])), null, 'it only says it works, which the chat says already')
})

test("what Claude is writing shows before its message is saved", async () => {
  const { draftOf } = await import('../ui/agentScreen.ts')
  const box = ['─'.repeat(60), '> ', '─'.repeat(60), '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt']
  const writing = screen(['> why is the total off?', '', '● Bash(npm test)', '  ⎿  4 passed', '', '● The total is off because each line', '  is rounded before the sum, so half cents', '  add up.', '', '✻ Writing… (9s · ↓ 300 tokens · esc to interrupt)', ...box])
  assert.equal(draftOf('claude', writing), 'The total is off because each line is rounded before the sum, so half cents add up.')
  const stepping = screen(['● The total is off.', '', '● Read(src/cart.ts)', '', '✻ Reading… (3s · esc to interrupt)', ...box])
  assert.equal(draftOf('claude', stepping), null, 'its last block is a step, not words')
  assert.equal(draftOf('claude', screen(['● All done.', '', ...box])), null, 'nothing when it is not working')
  assert.equal(draftOf('codex', writing), null)
  // a step that is running blinks its dot, and then it reads as plain lines: either way it is a step, not words
  const said = ['● Amazon was blocked, so I will see how much Home Depot covers.', '', '● Calling claude-in-chrome 2 times… (ctrl+o to expand)', '', '✻ Working… (1m · ↓ 3.9k tokens · esc to interrupt)', ...box]
  assert.equal(draftOf('claude', screen(said)), null, 'the dot is lit')
  assert.equal(draftOf('claude', screen(said.map((r) => r.replace('● Calling', '  Calling')))), null, 'the dot is dark')
})

test("a new Codex mode sent while it works starts with the next message, and shellBay says so", async () => {
  const { modeWaits } = await import('../ui/agentScreen.ts')
  assert.equal(modeWaits('codex', '/permissions', 'working'), true)
  assert.equal(modeWaits('codex', '/permissions', 'needs-you'), true, 'it asks for approval within the task')
  assert.equal(modeWaits('codex', '/permissions', 'idle'), false, 'no task runs, so it starts now')
  assert.equal(modeWaits('codex', 'what permissions do you have?', 'working'), false, 'only the command')
  assert.equal(modeWaits('claude', '/permissions', 'working'), false, "Claude's command is about rules, not a mode")
})
