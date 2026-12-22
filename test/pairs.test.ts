import { test } from 'node:test'
import assert from 'node:assert/strict'
import { heardPairs } from '../ui/pairs.ts'

const s = (id: string, chatId: string, heard: { from: string; at: number; said: string }[] = []) => ({ id, chatId, heard }) as any

test('chats that sent each other messages through shellBay show as talking, Codex too, for a while', () => {
  const now = 1_000_000_000
  const list = [s('a', 'chat-a'), s('b', 'thread-b', [{ from: 'a', at: now - 30_000, said: 'read LOOP.md' }]), s('c', 'chat-c', [{ from: 'b', at: now - 11 * 60_000, said: 'old' }])]
  assert.deepEqual(heardPairs(list, now), [{ a: 'chat-a', b: 'thread-b', said: 'read LOOP.md', now: true }])
  assert.deepEqual(heardPairs([s('a', 'chat-a'), s('b', 'thread-b', [{ from: 'gone', at: now, said: 'x' }])], now), [], 'only chats in the list')
})
