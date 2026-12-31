/** Manual only. Signed-in CLI sends fictional work to two fake chats in a temporary home. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { EXE, endKeeper, engines, launch, newHome, until } from './drive.mjs'

const provider = process.argv[2]
const define = process.argv.includes('--define')
if (define) assert.ok(process.argv.includes('--vocabulary'))
assert.ok(['claude','codex'].includes(provider) && process.argv[3] === '--use-subscription')
for (const k of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL','OPENAI_BASE_URL']) assert.ok(!process.env[k], k)
const home = newHome(), { claude, log } = engines(home)
const app = await launch(home), q = JSON.stringify
const prompt = 'In this isolated fictional test, call shellbay send_message once to "group" to hand off these work records. Use no other tools. After sending, answer only SENT. Records: R140 edges reverted. Retain R139 colour correction. R138 comparison baseline only. 3/4 paintings improved. Fruit saturation possibly worse, blind review pending. Publish only after both approvals. One approved so far. Reviewer needs to check oil/tests.ts.'
try {
  const p = await app.page()
  await until('window', async () => /Start a session/.test(await p.text()))
  await p.eval(`await bay.ask('beta',{feature:'aal',on:true})`)
  const make = async title => {
    const s = await p.eval(`return await bay.ask('create',{command:${q(claude)},cwd:${q(home)}})`)
    await p.eval(`await bay.ask('rename',{id:${q(s.id)},title:${q(title)}})`)
    return s.id
  }
  const sender = await make('Test sender'), a = await make('Fake A'), b = await make('Fake B')
  const told = () => fs.existsSync(log) ? fs.readFileSync(log,'utf8') : ''
  await until('fake chats', () => told().split('--input-format').length > 3)
  const env = { ...process.env, SHELLBAY_HOME: home, SHELLBAY_SESSION: sender }
  const tool = (method, params) => JSON.parse(execFileSync(EXE, ['--tools'], {
    env, input:q({jsonrpc:'2.0', id:1, method, params})+'\n', encoding:'utf8', timeout:15000
  })).result
  for (const to of [a,b]) assert.equal(tool('tools/call',{name:'send_message',arguments:{to,message:'Ready'}}).isError,false)
  const npm = path.join(process.env.APPDATA,'npm/node_modules')
  const config = {command:EXE,args:['--tools'],env:{SHELLBAY_HOME:home,SHELLBAY_SESSION:sender}}
  const cmd = provider === 'claude'
    ? [path.join(npm,'@anthropic-ai/claude-code/bin/claude.exe'), '-p','--setting-sources','project','--strict-mcp-config','--no-session-persistence','--mcp-config',q({mcpServers:{shellbay:config}}),'--tools','','--allowedTools',define?'mcp__shellbay__send_message,mcp__shellbay__aal_define':'mcp__shellbay__send_message','--output-format','json']
    : ['node',path.join(npm,'@openai/codex/bin/codex.js'),'exec','--ignore-user-config','--skip-git-repo-check','--ephemeral','--sandbox','read-only','--json',
      '-c', 'mcp_servers.shellbay.command='+q(EXE), '-c', 'mcp_servers.shellbay.args=["--tools"]',
      '-c','mcp_servers.shellbay.env_vars=["SHELLBAY_SESSION","SHELLBAY_HOME"]',
      '-c','mcp_servers.shellbay.tools.send_message.approval_mode="approve"',
      ...(define?['-c','mcp_servers.shellbay.tools.aal_define.approval_mode="approve"']:[]),
      '-c','mcp_servers.shellbay.enabled_tools='+q(define?['send_message','aal_define']:['send_message']),'-']
  const received = () => told().split('\n').filter(l=>l.startsWith('SAID ') && l.includes('to the group with'))
  if (process.argv.includes('--vocabulary')) {
    // The isolated home has no saved device. Explicit manual subscription tests use browser sign-in.
    const plan=()=>p.eval("return (await bay.ask('beta',{})).find(f=>f.key==='aal').empirical")
    await p.eval("await bay.ask('beta',{feature:'aal',empirical:'connect'})")
    await until('Empirical sign-in',async()=>!(await plan()).busy,420000)
    const access=await plan()
    assert.ok(access.ready,access.message)
    const phrase='double-resolution oil canvas texture regression verification against previous baseline'
    const report=()=>p.eval(`return await bay.ask("aal-shadow",{id:${q(sender)}})`)
    await p.eval(`await bay.ask('aal-shadow',{id:${q(sender)}, live:true, direct:true, adaptive:true, agentTools:${define}})`)
    if (!define) for (let i=0;i<3;i++) {
      assert.equal(tool('tools/call',{name:'send_message',arguments:{to:a,message:'R'+i+': '+phrase+'.'}}).isError,false)
    }
    if (define) await until('tools',()=>tool('tools/list',{}).tools.some(t=>t.name==='aal_define'))
    else await until('term',async()=> (await report()).vocabulary.terms===1)
    const input=define ? `Fictional isolated test. Call shellbay aal_define once for the exact review name "${phrase}". Use the returned code in two separate shellbay send_message broadcasts to "group" for that review. First R101 pending, then R102 passed. No other tools. Finish with SENT.` : `This is an isolated test. Use shellbay send_message to send two separate group broadcasts in order to "group". First announce that R101 is pending, then announce that R102 passed. Include the full review name in both, using any shortcut offered by the tool for that name. Review name is "${phrase}". No other tools. Finish with SENT.`
    execFileSync(cmd[0],cmd.slice(1),{cwd:home, env, input,encoding:'utf8',timeout:90000,stdio:['pipe','pipe','pipe']})
    await until('two broadcasts',()=>received().length===4,8000)
    const bodies=received().map(l=>JSON.parse(l.slice(5)).split(']\n\n')[1].split('\n\n[')[0])
    const stats=(await report()).vocabulary
    console.log(q({provider,stats,bodies}))
    assert.ok(bodies.every(m=>m.includes(phrase)))
    assert.equal(bodies.filter(m=>m.includes('R101') && /pending/i.test(m)).length,2)
    assert.equal(bodies.filter(m=>m.includes('R102') && /passed/i.test(m)).length,2)
    assert.ok(stats.uses>0)
    if (define) { assert.equal(stats.uses,2); assert.equal(stats.terms,0); assert.equal(stats.temporary,1) }
  } else for (const direct of (provider === 'claude' ? [false,true] : [true,false])) {
    await p.eval(`await bay.ask('aal-shadow',{id:${q(sender)}, live:true, direct:${direct}})`)
    await until('persisted', () => JSON.parse(fs.readFileSync(path.join(home,'aal-shadow.json'),'utf8')).direct === direct)
    const desc = tool('tools/list',{}).tools.find(t=>t.name==='send_message').description
    assert.equal(desc.includes('verbatim'),direct)
    const before = received().length
    const start = performance.now()
    const result = execFileSync(cmd[0], cmd.slice(1), {cwd:home,env,input:prompt,encoding:'utf8',timeout:90000,stdio:['pipe','pipe','pipe']})
    const seconds = (performance.now()-start)/1000
    await until('two recipients',()=>received().length === before+2,5000).catch(err => {
      if (provider === 'codex') for (const line of result.trim().split('\n')) {
        const e = JSON.parse(line)
        console.error(e.type, e.item?.type, e.item?.error?.message, e.item?.text?.slice(0,200))
      }
      throw err
    })
    const bodies = received().slice(before).map(l=>JSON.parse(l.slice(5)).split(']\n\n').slice(1).join(']\n\n').split('\n\n[')[0])
    assert.equal(bodies[0],bodies[1])
    const u = JSON.parse(result.trim().split('\n').at(-1)).usage
    console.log(q({provider,direct,seconds,input:u.input_tokens+(u.cache_creation_input_tokens??0)+(u.cache_read_input_tokens??0),output:u.output_tokens,body:bodies[0]}))
  }
} finally {
  if (process.argv.includes('--vocabulary')) {
    const page=await app.page().catch(()=>null)
    await page?.eval("await bay.ask('beta',{feature:'aal',empirical:'disconnect'})").catch(()=>{})
  }
  app.killTree(); await endKeeper(home)
}
