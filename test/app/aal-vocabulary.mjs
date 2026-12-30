import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { EXE, endKeeper, engines, launch, newHome, until } from './drive.mjs'

test('Empirical learns once per send and only taught senders can use a shortcut', async () => {
  const home = newHome(), {claude,log} = engines(home), app = await launch(home)
  try {
    const p=await app.page(), q=JSON.stringify
    await until('window', async () => /Start a session/.test(await p.text()))
    await p.eval(`await bay.ask('beta',{feature:'aal',on:true})`)
    const make = async (title,cwd=home) => {
      const s=await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(cwd)}})`)
      await p.eval(`await bay.ask('rename',{id:${q(s.id)},title:${q(title)}})`)
      return s.id
    }
    const sender=await make('Painter'), receiver=await make('Reviewer')
    const other=await make('Other',fs.mkdtempSync(path.join(home,'other-')))
    const told=()=>fs.existsSync(log) ? fs.readFileSync(log,'utf8') : ''
    await until('three chats',()=>told().split('--input-format').length>3)
    const report=(id=sender,settings={})=>p.eval(`return await bay.ask("aal-shadow",{id:${q(id)},...${q(settings)}})`)
    const send=(id,to,message)=>JSON.parse(execFileSync(EXE,['--tools'],{
      env:{...process.env,SHELLBAY_HOME:home,SHELLBAY_SESSION:id},encoding:'utf8',timeout:10000,
      input:q({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'send_message',arguments:{to,message}}})+'\n'
    })).result
    assert.equal((await report()).adaptive,false)
    await report(sender,{direct:true,live:true})
    await p.eval(`document.querySelector('[data-session=${q(sender)}]').click()`)
    await until('Usage tab',()=>p.eval("return [...document.querySelectorAll('aside.files .views button')].some(b=>b.innerText.trim()==='Usage')"))
    await p.eval("[...document.querySelectorAll('aside.files .views button')].find(b=>b.innerText.trim()==='Usage').click()")
    await until('opt-in',()=>p.eval("return document.querySelectorAll('.aal-shadow input:enabled').length===2"))
    await p.eval("document.querySelectorAll('.aal-shadow input')[1].click()")
    await until('active',async()=> (await report()).adaptive)
    const config=await report()
    assert.ok(config.vocabulary.available,'install Empirical CLI with AAL module')
    const phrase='double-resolution oil canvas texture regression verification against previous baseline'
    for (let i=0;i<3;i++){
      const receipt=send(sender,receiver,'R'+i+': '+phrase+'.')
      assert.equal(receipt.isError,false)
      assert.doesNotMatch(receipt.content[0].text,/§A/)
    }
    await until('learned',async()=> (await report()).vocabulary.terms===1)
    assert.equal((await report(other)).vocabulary.terms,0)
    const receipt=send(sender,receiver,'R3: '+phrase+'.')
    const code=receipt.content[0].text.match(/§A\d{6}/)?.[0]
    assert.ok(code,receipt.content[0].text)
    const cli=path.join(process.env.APPDATA,'npm/node_modules/@empirical-gauzza/cli/bin/empirical.js')
    const empirical=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,'aal',...args],{
      cwd:home,env:{...process.env,SHELLBAY_HOME:home},encoding:'utf8',timeout:10000
    }))
    assert.equal(empirical('status').terms,1)
    assert.deepEqual(empirical('lookup',code),{code,phrase})
    assert.equal(send(other,receiver,'Wrong scope '+code).isError,true)
    assert.equal(send(receiver,sender,'Untaught '+code).isError,true)
    assert.equal(send(sender,receiver,code+'123').isError,true)
    assert.equal(send(sender,receiver,'Unknown §A000000 '+code+'0').isError,true)
    assert.equal(send(sender,receiver,'R4: '+code+' pending. Do not ship.').isError,false)
    await until('expanded delivery',()=>told().includes('R4: '+phrase+' pending. Do not ship.'))
    const repeated=Array.from({length:7},(_,i)=>'R'+(10+i)+': '+code+'.').join('\n')
    assert.equal(send(sender,receiver,repeated).isError,false)
    await until('inline key',()=>told().includes('[AAL term '+code+' = '+phrase+']'))
    await until('key counted',async()=> (await report()).today?.term_deliveries===1)
    const stats=(await report()).vocabulary
    assert.equal(stats.hints,1)
    assert.equal(stats.uses,8)
    assert.ok(stats.avoided>stats.cost)
    console.log('Local AAL smoke test',stats)
    await report(sender,{live:false})
    assert.equal(send(sender,receiver,'Shadow '+code).isError,true)
    await report(sender,{paused:true,live:true})
    assert.equal(send(sender,receiver,'Paused '+code).isError,true)
    assert.doesNotMatch(told(),/Wrong scope|Untaught|Paused §A/)
    assert.ok(!fs.readFileSync(path.join(home,'aal-shadow.json'),'utf8').includes(phrase))
  } finally { app.killTree(); await endKeeper(home) }
})
