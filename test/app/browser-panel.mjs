// The browser panel as the person uses it: its tabs, toolbar, size, and a window of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { sleep, until } from './drive.mjs'
import { site, hits, start, tools, q, said, pick, tab, pressed, pageTabs, panel, click, goTo, showingUrl, labelOf } from './browser-site.mjs'

test('A page an agent opens shows by itself, each time, and when Matt comes to its chat', async () => {
  const t = await start()
  try {
    const one = await t.chat(), two = await t.chat()
    const a = tools(t, one), b = tools(t, two)
    await pick(t, one)
    await tab(t.p, 'Files')
    // another chat asks first, in a turn that goes on
    assert.equal((await b.call('browser_open', { url: `${site}/other` })).isError, false)
    assert.equal(await pressed(t.p), 'Files', "another chat's page doesn't open the panel's browser")
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    await until('the first page by itself', async () => (await pressed(t.p)) === 'Home' && (await t.state()).shown)
    // back to Files, and a second page in the same turn
    await tab(t.p, 'Files')
    await until('the page out of sight', async () => !(await t.state()).shown)
    assert.equal((await a.call('browser_open', { url: `${site}/next` })).isError, false)
    await until('the second page by itself', async () => (await pressed(t.p)) === 'Next' && (await t.state()).shown)
    await tab(t.p, 'Files')
    await pick(t, two)
    await until("the other chat's page, on coming to it", async () => (await pressed(t.p)) === 'Other' && (await t.state()).shown)
    // it opened once: Files stays Files after that
    await tab(t.p, 'Files')
    await pick(t, one); await pick(t, two)
    await sleep(500)
    assert.equal(await pressed(t.p), 'Files')
    a.end(); b.end()
  } finally { await t.end() }
})

test('Each chat shows its own pages only, and has its own one in front', async () => {
  const t = await start()
  try {
    const one = await t.chat(), two = await t.chat(), three = await t.chat()
    const a = tools(t, one), b = tools(t, two)
    await pick(t, one)
    await a.call('browser_open', { url: `${site}/` })
    await a.call('browser_open', { url: `${site}/next` })
    await b.call('browser_open', { url: `${site}/other` })
    await until('its two pages', async () => (await pageTabs(t)).join() === 'Home,Next')
    assert.ok(await tab(t.p, 'Home'))
    await until('Home in front', async () => (await pressed(t.p)) === 'Home')
    await pick(t, two)
    await until("the second chat's page alone", async () => (await pageTabs(t)).join() === 'Other' && (await showingUrl(t)).endsWith('/other'))
    // a chat with no pages has none, and nothing of another's shows
    await pick(t, three)
    await until('no pages', async () => { const s = await t.state(); return !(await pageTabs(t)).length && s.showing === null })
    // Matt's own new tab belongs to the chat he is in
    assert.ok(await click(t, 'New tab'))
    await until('his tab', async () => (await pageTabs(t)).join() === 'New tab')
    await pick(t, one)
    await until('Home still in front', async () => (await pageTabs(t)).join() === 'Home,Next' && (await showingUrl(t)).endsWith(':' + new URL(site).port + '/'))
    // closing the one in front brings the chat's other page, not another chat's
    assert.ok(await click(t, 'Close Home'))
    await until('Next in front', async () => (await pageTabs(t)).join() === 'Next' && (await showingUrl(t)).endsWith('/next')).catch(async (e) => { throw new Error(`${e.message} | tabs ${await pageTabs(t)} | ${JSON.stringify(await t.state())}`) })
    a.end(); b.end()
  } finally { await t.end() }
})

test('A long page name is cut inside its tab', async () => {
  const t = await start()
  try {
    const id = await t.chat(), a = tools(t, id)
    await pick(t, id)
    for (let n = 0; n < 3; n++) assert.equal((await a.call('browser_open', { url: `${site}/long` })).isError, false)
    await until('three tabs', async () => (await pageTabs(t)).length === 3)
    const tabs = await t.p.eval(`return [...document.querySelectorAll('.files .browser-tab')].map((el) => { const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right] }; return { tab: box(el), name: box(el.querySelector('.name span')), close: box(el.querySelector('.close')) } })`)
    for (const [i, x] of tabs.entries()) {
      assert.ok(x.tab[1] - x.tab[0] <= 181, `as wide as a tab: ${JSON.stringify(x)}`)
      assert.ok(x.name[1] <= x.close[0] + 1 && x.close[1] <= x.tab[1] + 1, `its name and close button inside it: ${JSON.stringify(x)}`)
      if (i) assert.ok(tabs[i - 1].tab[1] <= x.tab[0] + 1, 'tabs do not overlap')
    }
    assert.ok(tabs[0].name[1] - tabs[0].name[0] > 100, `enough of the name to read: ${JSON.stringify(tabs[0])}`)
    await until('the whole picked tab in sight', () => t.p.eval(`const r = document.querySelector('.files .views').getBoundingClientRect(), c = document.querySelector('.files .browser-tab[data-on] .close').getBoundingClientRect(); return c.right <= r.right + 1`))
    if (process.env.SHOT) await t.p.shot(process.env.SHOT)
    a.end()
  } finally { await t.end() }
})

test('The toolbar shows the tabs, and New tab, a tab\'s close button and the address bar work', async () => {
  const t = await start()
  try {
    await panel(t)
    await until('a tab', async () => (await t.state()).tabs.length === 1)
    assert.equal(await pressed(t.p), 'New tab')
    assert.ok(!(await t.p.eval(`return [...document.querySelectorAll('.files .tab-row button')].some((b) => b.textContent === 'Browser')`)), 'no Browser tab holding tabs of its own')
    assert.ok(await t.p.eval(`return [...document.querySelectorAll('.files .tab-row button')].some((b) => b.textContent === 'Files')`))
    await goTo(t, `${site}/`)
    await until('its title in the tab row', async () => (await pressed(t.p)) === 'Home')
    // Files shows the files, and picking the page tab again shows the page
    assert.ok(await tab(t.p, 'Files'))
    await until('the page out of sight', async () => !(await t.state()).shown)
    assert.ok(await tab(t.p, 'Home'))
    await until('the page again', async () => (await t.state()).shown)
    await goTo(t, 'two words')
    await until('a search', async () => (await showingUrl(t)).startsWith(`${site}/search?q=two+words`))
    const id = (await t.state()).showing
    assert.ok(await click(t, `Close ${(await t.state()).tabs[0].title}`))
    await until('the tab gone', async () => !(await t.state()).tabs.some((x) => x.id === id))
  } finally { await t.end() }
})

test('Text size makes everything larger, is kept, and the page in the panel still fills its place', async () => {
  const t = await start()
  try {
    const a = await panel(t); await goTo(t, `${site}/size`)
    // in real pixels: the empty place in the panel, and the page in it
    const place = () => t.p.eval(`const r=document.querySelector('.browser-view').getBoundingClientRect();return [r.width*devicePixelRatio,r.height*devicePixelRatio]`)
    const inner = async () => ((await t.state()).tabs[0]?.title ?? '').split(' ').map(Number)
    const fits = async () => { const [p, w] = [await place(), await inner()]; return p[0] > 100 && p[0] - w[0] >= 0 && p[0] - w[0] < 24 && p[1] - w[1] >= 0 && p[1] - w[1] < 24 } // its window has a thin frame
    await until('the page in its place', fits)
    const was = await t.p.eval('return devicePixelRatio')
    await t.p.eval(`document.querySelector('button.gear').click()`)
    await until('the setting', () => t.p.eval(`const b=[...document.querySelectorAll('.settings:not([hidden]) button')].find(b=>b.ariaLabel==='Larger text');b?.click();return !!b`))
    await until('everything larger', async () => Math.abs(await t.p.eval('return devicePixelRatio') / was - 1.1) < 0.01)
    // Ctrl and = outside a terminal does the same
    await t.p.key('Ctrl+=')
    await until('larger again', async () => Math.abs(await t.p.eval('return devicePixelRatio') / was - 1.2) < 0.01)
    await t.p.eval(`document.querySelector('[data-session="${a}"]').click()`)
    await until('the page in its larger place', fits)
    // the web view writes its settings down some seconds later, and the restart is a sudden end
    const written = (d) => fs.readdirSync(d, { withFileTypes: true }).some((e) => { const f = path.join(d, e.name); try { return e.isDirectory() ? written(f) : /leveldb/.test(d) && e.name.endsWith('.log') && /size[^a-z]{1,6}120/.test(fs.readFileSync(f, 'latin1')) } catch { return false } })
    await until('the size on disk', () => written(t.home), 60_000)
    await t.restart()
    await until('the same size after a restart', async () => Math.abs(await t.p.eval('return devicePixelRatio') / was - 1.2) < 0.01).catch(async (e) => { throw new Error(`${e.message}: kept ${await t.p.eval(`return localStorage.getItem('size')`)}, shows ${await t.p.eval('return devicePixelRatio')}, was ${was}`) })
  } finally { await t.end() }
})

test('Back, forward and reload', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/link-out`)
    await until('the first page loaded', async () => { const s = await t.state(), x = s.tabs.find((x) => x.id === s.showing); return x?.url.endsWith('/link-out') && !x.loading })
    await goTo(t, `${site}/next`)
    await until('the second page loaded', async () => { const s = await t.state(), x = s.tabs.find((x) => x.id === s.showing); return x?.url.endsWith('/next') && !x.loading })
    assert.ok(await click(t, 'Back'))
    await until('back', async () => (await showingUrl(t)).endsWith('/link-out'))
    assert.ok(await click(t, 'Forward'))
    await until('forward', async () => (await showingUrl(t)).endsWith('/next'))
    const was = hits['/next']
    assert.ok(await click(t, 'Reload'))
    await until('reloaded', () => hits['/next'] > was)
  } finally { await t.end() }
})

test('While an agent uses a tab, the toolbar says which chat, with Stop the agent here', async () => {
  const t = await start()
  try {
    const id = await panel(t), a = tools(t, id)
    assert.equal((await a.call('browser_open', { url: `${site}/` })).isError, false)
    await until('the agent line', async () => /is using this tab/.test(await t.p.eval(`return document.querySelector('.browser-agent')?.textContent ?? ''`)))
    assert.ok(await click(t, 'Stop the agent here'))
    const r = await until('refused', async () => { const x = await a.call('browser_read'); return x.isError && x })
    assert.equal(said(r), 'The person stopped you using this tab.')
    a.end()
  } finally { await t.end() }
})

test('A download shows its name with Show in folder', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page', async () => (await showingUrl(t)).endsWith('/'))
    await goTo(t, `${site}/file.txt`)
    await until('the download line', async () => /file\.txt/.test(await t.p.eval(`return document.querySelector('.browser-download')?.textContent ?? ''`)), 20_000)
    assert.ok(await t.p.eval(`return [...document.querySelectorAll('.browser-download button')].some((b) => b.textContent === 'Show in folder')`))
    await until('the file', () => fs.existsSync(path.join(t.home, 'downloads', 'file.txt')))
  } finally { await t.end() }
})

test('A menu over the panel shows a still picture of the page in its place', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown && (await showingUrl(t)).endsWith('/'))
    await t.p.eval(`document.body.dataset.over = '1'`)
    await until('a still picture instead', async () => !(await t.state()).shown && await t.p.eval(`return !!document.querySelector('.browser-view img')`))
    await t.p.eval(`delete document.body.dataset.over`)
    await until('the page again', async () => (await t.state()).shown && !(await t.p.eval(`return !!document.querySelector('.browser-view img')`)))
  } finally { await t.end() }
})

test('The tabs follow whichever shellBay window shows the Browser tab', async () => {
  const t = await start()
  try {
    const id = await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown)
    const main = await labelOf(t.p)
    assert.equal((await t.state()).window, main, 'held by the main window')
    // the chat moves to a separate window, whose side panel shows the Browser tab
    await t.p.eval(`localStorage.setItem('files alone', '1'); bay.popOut(${q(id)})`)
    const p2 = await t.app.page((x) => x.url.includes('#session='))
    await until('its page tab', () => tab(p2, 'Home'))
    // the quiet window opens narrower than the 900 pixels its side panel needs; as if it were wider, the panel shows
    await p2.eval(`document.head.insertAdjacentHTML('beforeend', '<style>@media (max-width: 900px) { .files { display: block !important } }</style>')`)
    const other = await labelOf(p2)
    await until('the tabs moved there', async () => (await t.state()).window === other)
    assert.equal((await t.state()).tabs.length, 1)
    p2.close()
  } finally { await t.end() }
})

test('Pop out gives the browser its own window, and Back in the panel puts it back', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown)
    const main = await labelOf(t.p)
    assert.ok(await click(t, 'Pop out'))
    const p2 = await t.app.page((x) => x.url.endsWith('#browser'))
    const own = await labelOf(p2)
    await until('in its own window', async () => { const s = await t.state(); return s.popped && s.window === own && s.shown })
    await until('the panel says where it is', async () => /in its own window/.test(await t.p.eval(`return document.querySelector('.browser')?.textContent ?? ''`)))
    assert.ok(await click(t, 'Back in the panel'))
    await until('back in the panel', async () => { const s = await t.state(); return !s.popped && s.window === main && s.tabs.length === 1 })
    await until('its window gone', async () => !(await t.app.pages()).some((x) => x.url.endsWith('#browser')))
  } finally { await t.end() }
})

test('Closing the popped-out window puts the browser back in the panel', async () => {
  const t = await start()
  try {
    await panel(t)
    await goTo(t, `${site}/`)
    await until('the page showing', async () => (await t.state()).shown)
    const main = await labelOf(t.p)
    assert.ok(await click(t, 'Pop out'))
    const p2 = await t.app.page((x) => x.url.endsWith('#browser'))
    await labelOf(p2)
    await until('popped', async () => (await t.state()).popped)
    await p2.eval(`bay.window('close')`)
    await until('back in the panel, its tab still open', async () => { const s = await t.state(); return !s.popped && s.window === main && s.tabs.length === 1 })
    await until('shown in the panel again', async () => (await t.state()).shown)
  } finally { await t.end() }
})
