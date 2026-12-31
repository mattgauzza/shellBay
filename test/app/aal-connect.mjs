import { test } from 'node:test'
import assert from 'node:assert/strict'
import { endKeeper, launch, newHome, until } from './drive.mjs'

test('a fresh profile can use basic AAL and is offered Empirical signup for learning', async () => {
  const home = newHome()
  const old = process.env.APPDATA
  let app
  try {
    // Give the child an empty npm install location. Never open a real browser in this test.
    process.env.APPDATA = home
    app = await launch(home)
    const p = await app.page()
    await until('window', async () => /Start a session/.test(await p.text()))
    const feature = await p.eval("return (await bay.ask('beta',{feature:'aal',on:true})).find(f=>f.key==='aal')")
    assert.equal(feature.empirical.ready, false)
    assert.equal(feature.empirical.busy, false)
    assert.equal(feature.options.find(o=>o.key==='live').can, true)
    assert.equal(feature.options.find(o=>o.key==='adaptive').can, false)
    await p.eval("[...document.querySelectorAll('body button')].find(b=>b.ariaLabel==='Settings').click()")
    await until('connect button', () => p.eval("return !![...document.querySelectorAll('#beta-program button')].find(b=>b.innerText==='Connect Empirical')"))
    assert.match(await p.text(), /Sign in or create an account/)
    await p.eval("await bay.ask('beta',{feature:'aal',on:false})")
    assert.equal(await p.eval("try {await bay.ask('beta',{feature:'aal',empirical:'cancel'});return false} catch {return true}"),true)
  } finally {
    if (old===undefined) delete process.env.APPDATA
    else process.env.APPDATA=old
    if (app) { app.killTree(); await endKeeper(home) }
  }
})
