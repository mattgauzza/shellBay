import { test } from 'node:test'
import assert from 'node:assert/strict'
import { limitsOf } from '../ui/limits.ts'
import { planOf } from '../ui/agentScreen.ts'

const row = (text: string) => ({ text, bright: text })

test("each agent's plan limits are read the way it gives them", () => {
  const claude = limitsOf('claude', { five_hour: { used_percentage: 18, resets_at: 1797874200 }, seven_day: { used_percentage: 72.4, resets_at: 1798020000 }, seven_day_opus: { used_percentage: 5, resets_at: null } }, null, null)
  assert.deepEqual(claude, [
    { name: '5-hour limit', used: 18, resets: 1797874200000 },
    { name: 'Weekly · all models', used: 72.4, resets: 1798020000000 },
    { name: 'Weekly · Opus', used: 5, resets: null },
  ])
  const codex = limitsOf('codex', null, [{ minutes: 300, used: 6, resets: 1 }, { minutes: 10080, used: 79, resets: 2 }], null)
  assert.deepEqual(codex, [{ name: '5-hour limit', used: 6, resets: 1 }, { name: 'Weekly limit', used: 79, resets: 2 }])
  const plan = planOf('copilot', { rows: [row(' C:\\work\\shop                Plan: 10/1,500 (1% used) · Session: 0 AIC used')], x: 0, y: 0, cols: 110 })
  assert.deepEqual(plan, { used: 1, count: '10 of 1,500' })
  assert.deepEqual(limitsOf('copilot', null, null, plan), [{ name: 'Premium requests this month', used: 1, resets: null, count: '10 of 1,500' }])
  assert.deepEqual(limitsOf('claude', null, null, null), [])
})
