// The Browser tab: a browser built into shellBay's window, with sign-ins of its own, that agents drive through their tools.
// Its pages come from a server these tests run, so nothing here reaches the internet, Matt's Chrome or his sign-ins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sleep, until } from './drive.mjs'
import { site, start, tools, q, said, pick, tab, answer, pressed, click } from './browser-site.mjs'

test('An agent opens a page in the built-in browser, reads it, and its click waits for Allow', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    await pick(t, id)
    const opened = await a.call('browser_open', { url: `${site}/link-out` })
    assert.equal(opened.isError, false, said(opened))
    assert.match(said(opened), /Opened "Links"/)
    const read = await a.call('browser_read')
    assert.match(said(read), /\[1\] link "Next"/)
    assert.match(said(read), /Somewhere else/)
    const clicked = a.call('browser_click', { number: 1 })
    const host = new URL(site).host
    await until('the card', async () => (await t.p.text()).includes(`Click link "Next" on ${host}?`), 15_000)
    await answer(t, 'Allow')
    const r = await clicked
    assert.equal(r.isError, false, said(r))
    await until('the next page showing', async () => { const s = await t.state(); return s.tabs.find((x) => x.id === s.showing)?.url.endsWith('/next') })
    a.end()
  } finally { await t.end() }
})

test('Typing into a password field always asks, and read never gives its value', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    await pick(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/form` })).isError, false)
    const read = said(await a.call('browser_read'))
    assert.doesNotMatch(read, /hunter2/)
    assert.match(read, /\[2\] password field/)
    const typed = a.call('browser_type', { number: 2, text: 'secret' })
    await until('the card', async () => (await t.p.text()).includes('Type into a password field on'), 15_000)
    await answer(t, "Don't allow")
    assert.match(said(await typed), /didn't allow/)
    a.end()
  } finally { await t.end() }
})

test('A chat Matt is not looking at works in its own tab without taking the view away', async () => {
  const t = await start()
  try {
    const mine = await t.chat(), other = await t.chat()
    await pick(t, mine)
    const m = tools(t, mine)
    assert.equal((await m.call('browser_open', { url: `${site}/` })).isError, false)
    await until('its page tab picked', async () => (await pressed(t.p)) === 'Home')
    const before = (await t.state()).showing
    const o = tools(t, other)
    const r = await o.call('browser_open', { url: `${site}/other` })
    assert.equal(r.isError, false, said(r))
    const s = await t.state()
    assert.equal(s.showing, before, 'still the tab Matt was looking at')
    assert.equal(s.tabs.length, 2)
    assert.equal(await pressed(t.p), 'Home')
    assert.equal(await t.p.eval(`return document.querySelector('[data-session="${mine}"]').getAttribute('aria-current')`), 'true')
    m.end(); o.end()
  } finally { await t.end() }
})

test('A tab not showing can still be read and screenshotted', async () => {
  const t = await start()
  try {
    const first = await t.chat(), second = await t.chat()
    await pick(t, first)
    const f = tools(t, first), s = tools(t, second)
    assert.equal((await f.call('browser_open', { url: `${site}/` })).isError, false)
    assert.equal((await s.call('browser_open', { url: `${site}/other` })).isError, false)
    const st = await t.state()
    assert.notEqual(st.tabs.find((x) => x.url.endsWith('/other')).id, st.showing, 'the second tab is not showing')
    assert.match(said(await s.call('browser_read')), /Another page/)
    const started = Date.now(), shot = await s.call('browser_screenshot', {}, 15_000)
    assert.equal(shot.isError, false, JSON.stringify(shot).slice(0, 300))
    assert.equal(shot.content[0].type, 'image')
    assert.ok(shot.content[0].data.length > 2000, `a real picture, ${shot.content[0].data.length} characters`)
    assert.ok(Date.now() - started < 10_000, 'within 10 seconds')
    f.end(); s.end()
  } finally { await t.end() }
})

test('Closing a tab while an agent uses it answers the agent', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    const started = Date.now(), opening = a.call('browser_open', { url: `${site}/slow` })
    const tabId = await until('its tab', async () => (await t.state()).tabs.find((x) => x.url.endsWith('/slow'))?.id)
    await t.p.eval(`bay.browserAct('close', ${q(String(tabId))})`)
    const r = await opening
    assert.equal(r.isError, true)
    assert.match(said(r), /closed/)
    assert.ok(Date.now() - started < 35_000)
    // the keeper isn't stuck: the chat can go on
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    a.end()
  } finally { await t.end() }
})

test('A page that never finishes loading still opens', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    const started = Date.now(), r = await a.call('browser_open', { url: `${site}/slow` })
    assert.equal(r.isError, false, said(r))
    assert.ok(Date.now() - started < 20_000, `answered in ${Date.now() - started} ms`)
    assert.match(said(await a.call('browser_read')), /Still coming/)
    a.end()
  } finally { await t.end() }
})

test('Two chats use the browser at once, each in its own tab', async () => {
  const t = await start()
  try {
    const one = await t.chat(), two = await t.chat()
    const a = tools(t, one), b = tools(t, two)
    await Promise.all([a.call('browser_open', { url: `${site}/link-out` }), b.call('browser_open', { url: `${site}/other` })])
    const [ra, rb] = await Promise.all([a.call('browser_read'), b.call('browser_read')])
    assert.match(said(ra), /Somewhere else/)
    assert.match(said(rb), /Another page/)
    const ca = a.call('browser_click', { number: 1 }), cb = b.call('browser_click', { number: 1 })
    await until('both cards', () => t.saved(one)?.browserAsk && t.saved(two)?.browserAsk, 15_000)
    assert.match(t.saved(one).browserAsk.text, /link "Next"/)
    assert.match(t.saved(two).browserAsk.text, /link "Onward"/)
    for (const id of [one, two]) await t.p.eval(`return await bay.ask('browser-allow',{ask:${q(t.saved(id).browserAsk.id)},allow:false})`)
    assert.match(said(await ca), /didn't allow/)
    assert.match(said(await cb), /didn't allow/)
    a.end(); b.end()
  } finally { await t.end() }
})

test('Stop the agent here stops that chat using the tab', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    const s = await t.state()
    assert.ok(s.tabs[0].agent, 'the tab says an agent uses it')
    await t.p.eval(`bay.browserAct('stop-agent', ${q(String(s.tabs[0].id))})`)
    const r = await until('refused', async () => { const x = await a.call('browser_read'); return x.isError && x })
    assert.equal(said(r), 'The person stopped you using this tab.')
    a.end()
  } finally { await t.end() }
})

test('Logins stay after shellBay restarts', async () => {
  const t = await start()
  try {
    await t.p.eval(`bay.browserAct('new', ${q(`${site}/cookie-set`)})`)
    const tabId = await until('signed in', async () => (await t.state()).tabs.find((x) => x.url.endsWith('/cookie-set') && !x.loading)?.id)
    // a closed tab lets the browser write what it holds
    await t.p.eval(`bay.browserAct('close', ${q(String(tabId))})`)
    await until('the tab gone', async () => (await t.state()).tabs.length === 0)
    await sleep(3000)
    await t.restart()
    const id = await t.chat(), a = tools(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/cookie-read` })).isError, false)
    assert.match(said(await a.call('browser_read')), /cookie:signed=yes/)
    a.end()
  } finally { await t.end() }
})

test('An agent shows a page it made in its artifacts folder, and publishes it when asked', async () => {
  const t = await start()
  try {
    const id = await t.chat()
    await pick(t, id)
    fs.mkdirSync(path.join(t.home, 'artifacts'), { recursive: true })
    fs.writeFileSync(path.join(t.home, 'artifacts', 'report.html'), '<title>Weekly report</title><h1>Weekly report</h1>')
    const a = tools(t, id)
    const shown = await a.call('show_artifact', { path: 'artifacts/report.html' })
    assert.equal(shown.isError, false, said(shown))
    assert.match(said(shown), /Weekly report/)
    await until('its page tab picked and showing', async () => (await pressed(t.p)) === 'Weekly report' && (await t.state()).shown)
    const outside = path.join(os.tmpdir(), `shellbay-outside-${process.pid}.html`)
    fs.writeFileSync(outside, '<title>Private</title>')
    const refused = await a.call('show_artifact', { path: outside })
    assert.equal(refused.isError, true)
    assert.match(said(refused), /outside this chat's folder/)
    fs.rmSync(outside, { force: true })
    const published = await a.call('publish_artifact', { path: 'artifacts/report.html', title: 'Weekly report' }, 60_000)
    assert.equal(said(published), 'Published: https://claude.ai/artifact/PRETEND1')
    a.end()
  } finally { await t.end() }
})

test('With shellBay\'s window closed, browser tools say so', async () => {
  const t = await start()
  try {
    const id = await t.chat()
    t.app.killTree()
    const a = tools(t, id)
    const r = await until('the keeper notices', async () => { const x = await a.call('browser_open', { url: `${site}/` }); return x.isError && x }, 20_000)
    assert.equal(said(r), "shellBay's window is closed, so the browser isn't there. Ask the person to open shellBay.")
    a.end()
  } finally { await t.end() }
})
