import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { endKeeper, launch, newHome, until } from './drive.mjs'

const shots = path.resolve('out/shots')

// a small npm program set up as if it were an agent, so a real update can run without touching the agents on this PC
test('an agent with a newer version is told about, and updated from Settings', async () => {
  const home = newHome(), prefix = path.join(home, 'npm')
  execFileSync('cmd', ['/d', '/c', 'npm', 'install', '-g', '--prefix', prefix, 'cowsay@1.5.0'], { stdio: 'ignore' })
  fs.copyFileSync(path.join(prefix, 'cowsay.cmd'), path.join(prefix, 'auggie.cmd'))
  const newest = execFileSync('cmd', ['/d', '/c', 'npm', 'view', 'cowsay', 'version'], { encoding: 'utf8' }).trim()
  const was = process.env.PATH
  process.env.PATH = `${prefix};${was}`
  const app = await launch(home)
  process.env.PATH = was
  try {
    const p = await app.page(), text = (q) => p.eval(`return document.querySelector(${JSON.stringify(q)})?.innerText ?? ''`)
    await until('the window', async () => /Start a session/.test(await p.text()))
    await p.eval(`document.querySelector('button.gear').click()`)
    await until('the agent and its newer version', async () => new RegExp(`Auggie 1\\.5\\.0\\s+${newest.replaceAll('.', '\\.')} is out\\.`).test(await text('#agent-updates')), 60_000)
    // told once in the notifications, and clicking it shows the place to update
    await p.eval(`document.querySelector('.bell button.tool').click()`)
    await until('the notification', async () => new RegExp(`Auggie ${newest.replaceAll('.', '\\.')} is out[\\s\\S]*You have 1\\.5\\.0`).test(await text('.news')))
    await p.shot(path.join(shots, 'agent-update-news.png'))
    await p.eval(`[...document.querySelectorAll('.news button')].find(b=>/Auggie/.test(b.innerText)).click()`)
    assert.equal(await p.eval(`return document.querySelector('.page.settings').hidden`), false)
    await p.shot(path.join(shots, 'agent-updates.png'))
    await p.eval(`[...document.querySelectorAll('#agent-updates button')].find(b=>b.innerText.trim()==='Update Auggie').click()`)
    await until('the newest version', async () => new RegExp(`Auggie ${newest.replaceAll('.', '\\.')}\\s+This is the newest version\\.`).test(await text('#agent-updates')), 120_000)
    // the notification goes once it is installed
    // the bell learns of it with the next list of agents, a moment after Settings does
    await until('the notification to go', async () => !/Auggie/.test(await p.eval(`return localStorage.getItem('news')`)), 10_000)
    assert.equal(await p.eval(`return await bay.agentAuto()`), false)
    assert.equal(await p.eval(`return await bay.agentAuto(true)`), true)
  } finally {
    app.killTree()
    await endKeeper(home)
  }
})
