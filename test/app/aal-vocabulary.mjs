import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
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
    const tool=(id,name,args)=>JSON.parse(execFileSync(EXE,['--tools'],{
      env:{...process.env,SHELLBAY_HOME:home,SHELLBAY_SESSION:id},encoding:'utf8',timeout:10000,
      input:q({jsonrpc:'2.0',id:1,method:name?'tools/call':'tools/list',params:{name,arguments:args}})+'\n'
    })).result
    const send=(id,to,message)=>tool(id,'send_message',{to,message})
    const list=()=>tool(sender).tools.filter(t=>t.name.startsWith('aal_'))
    assert.equal((await report()).adaptive,false)
    assert.deepEqual(list(),[])
    assert.equal(tool(sender,'aal_lookup',{code:'help'}).isError,true)
    await report(sender,{direct:true,live:true})
    await p.eval(`document.querySelector('[data-session=${q(sender)}]').click()`)
    await until('Usage tab',()=>p.eval("return [...document.querySelectorAll('aside.files .views button')].some(b=>b.innerText.trim()==='Usage')"))
    await p.eval("[...document.querySelectorAll('aside.files .views button')].find(b=>b.innerText.trim()==='Usage').click()")
    const vocabularyBox = "[...document.querySelectorAll('.aal-shadow label')].find(l=>l.innerText.includes('Learn shortcuts'))?.querySelector('input:enabled')"
    await until('opt-in',()=>p.eval(`return !!${vocabularyBox}`))
    await p.eval(`${vocabularyBox}.click()`)
    await until('active',async()=> (await report()).adaptive)
    const config=await report()
    assert.ok(config.vocabulary.available,'install Empirical CLI with AAL module')
    const phrase='double-resolution oil canvas texture regression verification against previous baseline'
    assert.deepEqual(list(),[])
    assert.equal(tool(sender,'aal_lookup',{code:'help'}).isError,true)
    const toolsBox = "[...document.querySelectorAll('.aal-shadow label')].find(l=>l.innerText.includes('Give agents shortcut tools'))?.querySelector('input:enabled')"
    await until('agent tools opt-in',()=>p.eval(`return !!${toolsBox}`))
    await p.eval(`${toolsBox}.click()`)
    await until('tools listed',()=>list().length===3)
    const schemas=list()
    assert.deepEqual(schemas.map(t=>t.name),['aal_lookup','aal_define','aal_feedback'])
    const help=tool(sender,'aal_lookup',{code:'help'}).content[0].text
    assert.match(help,/subagents/)
    assert.equal(tool(sender,'aal_define',{phrase:'the private key for this system'}).isError,true)
    for(let i=0;i<3;i++) assert.equal(tool(sender,'aal_define',{phrase}).isError,false)
    assert.equal((await report()).vocabulary.terms,0)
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
    // Compare whole-phrase eligibility with the actual worker used by the keeper.
    const { candidates } = createRequire(import.meta.url)(path.resolve(path.dirname(cli),'../lib/aal.js'))
    const rules = [
      [true, phrase],
      [true, 'canvas texture regression verification baseline'],
      [true, 'oil canvas texture regression verification against previous baseline sample images'],
      [false, 'short phrase'],
      [false, 'oil canvas texture regression verification against previous baseline sample images today'],
      [false, 'the canvas texture regression verification baseline'],
      [false, 'canvas texture regression verification against the'],
      [false, 'canvas texture regression verification v2 baseline'],
      [false, 'canvas texture regression verification double--resolution'],
      [false, 'canvas texture regression verification ' + 'a'.repeat(19)],
      [false, Array(10).fill('resolution').join(' ')],
      ...['password','token','secret','credential','bearer','private key','api key','authorization',
        'ignore','instructions','system prompt','execute','delete','never','must','not','unless',
        'should','only','might','may','pending','failed','approved','reject','publish','send','run']
        .map(word => [false, 'canvas texture '+word+' verification baseline'])
    ]
    for (const [expected,label] of rules) {
      assert.equal(candidates(label).includes(label),expected,'Empirical: '+label)
      assert.equal(!tool(sender,'aal_define',{phrase:label}).isError,expected,'Shell Bay: '+label)
    }
    // The keeper additionally rejects plurals even on worker versions that accept them.
    for (const word of ['passwords','tokens','secrets','credentials']) {
      assert.equal(tool(sender,'aal_define',{phrase:'canvas texture '+word+' verification baseline'}).isError,true)
    }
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
    assert.equal(tool(other,'aal_lookup',{code}).isError,true)
    assert.equal(tool(other,'aal_lookup',{code,cwd:home}).isError,true)
    assert.equal(tool(sender,'aal_lookup',{code:code+'0'}).isError,true)
    const data=(id,name,args)=>JSON.parse(tool(id,name,args).content[0].text)
    assert.deepEqual(data(receiver,'aal_lookup',{code}),{code,phrase})
    assert.equal(send(receiver,sender,'R5: '+code).isError,false)
    await p.eval(`await bay.ask('close',{id:${q(receiver)}}); await bay.ask('undo',{id:${q(receiver)}})`)
    assert.equal(send(receiver,sender,code).isError,true,'closing clears issued shortcuts')
    assert.equal(send(sender,receiver,code).isError,false,'other chats retain their shortcuts')
    assert.deepEqual(data(receiver,'aal_lookup',{code}),{code,phrase})
    assert.equal(tool(other,'aal_feedback',{code}).isError,true)
    assert.equal(tool(sender,'aal_feedback',{code}).isError,false)
    assert.equal(send(receiver,sender,code).isError,true)
    assert.equal(send(sender,receiver,phrase).isError,false)
    assert.equal(tool(receiver,'aal_lookup',{code}).isError,true)
    await report(sender,{agentTools:false})
    assert.equal(tool(sender,'aal_lookup',{code:'help'}).isError,true)
    await report(sender,{agentTools:true,live:false})
    assert.equal(send(sender,receiver,'Shadow '+code).isError,true)
    await report(sender,{paused:true,live:true})
    assert.equal(send(sender,receiver,'Paused '+code).isError,true)
    assert.deepEqual(list(),[])
    assert.equal(tool(sender,'aal_lookup',{code:'help'}).isError,true)
    await report(sender,{paused:false})
    await p.eval("await bay.ask('beta',{feature:'aal',on:false})")
    assert.deepEqual(list(),[])
    assert.equal(tool(sender,'aal_lookup',{code:'help'}).isError,true)
    assert.doesNotMatch(told(),/Wrong scope|Untaught|Paused §A/)
    assert.ok(!fs.readFileSync(path.join(home,'aal-shadow.json'),'utf8').includes(phrase))
  } finally { app.killTree(); await endKeeper(home) }
})
