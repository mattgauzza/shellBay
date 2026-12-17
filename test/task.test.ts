import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { client, newHome, until } from './helpers.ts'

test('a task is asked of a new session whole, and takes the place of its last run', async () => {
  const home = newHome(), c = await client(home)
  try {
    // it says what it was given and stays, as an agent does
    fs.writeFileSync(path.join(home, 'agent.mjs'), `console.log('GOT'+JSON.stringify(process.argv.at(-1))+'END');setInterval(()=>{},1000)`)
    fs.writeFileSync(path.join(home, 'claude.cmd'), `@node "${path.join(home, 'agent.mjs')}" %*`)
    const task = { command: '.\\claude.cmd', cwd: home, title: 'Nightly tests', prompt: 'Fix "the cart" & run the tests\nthen write it down in C:\\notes\\' }
    const first = await c.ask('task', task)
    assert.equal(first.title, 'Nightly tests')
    assert.match(first.asked, /^Fix "the cart" & run the tests/)
    await c.ask('attach', { id: first.id, cols: 200, rows: 30 })
    await until('the request', () => c.has(first.id, /GOT.*END/))
    assert.equal(JSON.parse(/GOT(".*")END/.exec(c.text.get(first.id)!)![1]).trim(), "Fix 'the cart' & run the tests  then write it down in C:\\notes\\")
    const next = await c.ask('task', { ...task, after: first.id })
    assert.notEqual(next.id, first.id)
    assert.equal(c.sessions.get(first.id)!.open, false)

    // one that is not done is left alone
    const long = await c.ask('task', { command: 'ping -n 60 127.0.0.1', cwd: home, title: 'Long' })
    await until('it to run', () => c.sessions.get(long.id)?.status === 'running')
    await assert.rejects(c.ask('task', { command: 'ping -n 60 127.0.0.1', cwd: home, title: 'Long', after: long.id }), /still going/)
    assert.equal(c.sessions.get(long.id)!.open, true)
  } finally { await c.quit() }
})
