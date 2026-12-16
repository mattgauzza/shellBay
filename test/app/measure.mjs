// Measures the targets in the design on this PC. Run with: node test/app/measure.mjs [path to shellBay.exe]
import { execFileSync } from 'node:child_process'
import { endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const exe = process.argv[2], home = newHome(), began = performance.now()
const app = await launch(home, exe)
const at = (list, q) => list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))]
const ps = (script) => execFileSync('pwsh', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()

/** shellBay's own processes: the app with its children, and the keeper alone. Private working set, as Task Manager shows. */
function own() {
  const keeper = JSON.parse(execFileSync(process.execPath, ['-e', `console.log(require('fs').readFileSync(${JSON.stringify(home + '/keeper.json')},'utf8'))`], { encoding: 'utf8' })).pid
  const rows = JSON.parse(ps(`$app=${app.pid}; $all=Get-CimInstance Win32_Process; $ids=@($app); do { $n=$ids.Count; $ids=@($ids + @($all | ? { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | % ProcessId)) } while ($ids.Count -gt $n); $ids+=${keeper}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | ? { $ids -contains $_.IDProcess } | Select-Object IDProcess,WorkingSetPrivate,PercentProcessorTime | ConvertTo-Json`))
  return { keeper: rows.find((r) => r.IDProcess === keeper).WorkingSetPrivate / 2 ** 20, all: rows.reduce((n, r) => n + Number(r.WorkingSetPrivate), 0) / 2 ** 20, cpu: rows.reduce((n, r) => n + Number(r.PercentProcessorTime), 0) / 1e4 }
}

try {
  const p = await app.page()
  await until('the window', async () => /Start a session/.test(await p.text()))
  console.log(`window to usable: ${Math.round(performance.now() - began)} ms`)
  const start = (command) => p.eval(`return (await bay.ask('create',{command:${JSON.stringify(command)},cwd:${JSON.stringify(home)}})).id`)
  const look = async (id) => { await until('the session', () => p.eval(`const b=document.querySelector('[data-session="${id}"]');b?.click();return !!b`)); await sleep(800) }
  const screen = () => p.eval(`const b=shellbayTerminal.buffer.active;let o='';for(let i=0;i<b.length;i++)o+=b.getLine(i).translateToString(true)+'\\n';return o`)

  // an echo that does nothing else, so what is left is shellBay and Windows' terminal layer
  const echo = await start(`node -e "process.stdin.setRawMode(true);process.stdout.write('ready ');process.stdin.on('data',d=>process.stdout.write(d))"`)
  await look(echo)
  await until('the echo program', async () => /ready/.test(await screen()))
  const typed = await p.eval(`const t=shellbayTerminal,out=[];for(let i=0;i<200;i++){const x=performance.now();await new Promise(r=>{const d=t.onWriteParsed(()=>{d.dispose();r()});bay.write('${echo}','a')});out.push(performance.now()-x);await new Promise(r=>setTimeout(r,20))}return out`)
  console.log(`typing, key to terminal: median ${at(typed, 0.5).toFixed(1)} ms, 95th percentile ${at(typed, 0.95).toFixed(1)} ms`)

  const lines = await start(`node -e "setTimeout(()=>{let o='';for(let i=0;i<20000;i++)o+='line '+i+' '+'x'.repeat(80)+'\\n';process.stdout.write(o+'all-done\\n');setInterval(()=>{},1e3)},3000)"`)
  await look(lines)
  const frames = await p.eval(`const t=shellbayTerminal;let first=0,last=performance.now(),worst=0,n=0;await new Promise(r=>{const d=t.onWriteParsed(()=>{if(t.buffer.active.length>60&&!first)first=performance.now();const b=t.buffer.active;for(let i=Math.max(0,b.length-40);i<b.length;i++)if(b.getLine(i)?.translateToString(true)==='all-done'){d.dispose();r()}});const f=(x)=>{if(first){worst=Math.max(worst,x-last);n++}last=x;requestAnimationFrame(f)};requestAnimationFrame(f);setTimeout(r,20000)});return {ms:performance.now()-first,worst,n}`)
  console.log(`20,000 lines: ${Math.round(frames.ms)} ms, longest pause between frames ${Math.round(frames.worst)} ms`)

  for (let i = 2; i < 10; i++) await start(i % 2 ? '' : `node -e "for(let i=0;i<3000;i++)console.log('row '+i);setInterval(()=>{},1e3)"`)
  await sleep(6000)
  for (const id of await p.eval(`return [...document.querySelectorAll('[data-session]')].map(e=>e.dataset.session)`)) await look(id)
  await sleep(20_000)
  const a = own(), t = Date.now()
  await sleep(20_000)
  const b = own()
  console.log(`memory with 10 sessions: ${Math.round(b.all)} MB, of which keeper ${Math.round(b.keeper)} MB`)
  console.log(`CPU when idle: ${(((b.cpu - a.cpu) / (Date.now() - t)) * 100 / Number(process.env.NUMBER_OF_PROCESSORS)).toFixed(2)}% of the PC`)
  p.close()
} finally {
  app.killTree()
  await endKeeper(home)
}
process.exit()
