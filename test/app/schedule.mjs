import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { EXE, endKeeper, launch, newHome, sleep, until } from './drive.mjs'

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, '../../out/shots')
// a folder of its own in Windows' schedule, taken away at the end
const FOLDER = `shellBay test ${process.pid}`
const there = () => execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-ScheduledTask -TaskPath '\\${FOLDER}\\' -ErrorAction SilentlyContinue | % { $_.Actions.Arguments + '|' + $_.State + '|' + $_.Settings.Priority }) -join "\n"`], { windowsHide: true }).toString().trim()

test('a task is put in Windows’ schedule, runs as a session, and can be turned off and removed', async () => {
  process.env.SHELLBAY_TASKS = FOLDER
  const home = newHome(), app = await launch(home), env = { ...process.env, SHELLBAY_HOME: home }
  try {
    const p = await app.page(), shop = path.join(home, 'shop'), q = JSON.stringify
    fs.mkdirSync(shop)
    await until('the window', async () => /Start a session/.test(await p.text()))
    const press = (name, within = '.page.tasks') => p.eval(`const b=[...document.querySelectorAll(${q(`${within} button`)})].find(b=>b.innerText.trim()===${q(name)});b?.click();return !!b`)
    const type = (where, text) => p.eval(`const i=document.querySelector(${q(where)});i.focus();Object.getOwnPropertyDescriptor(i.constructor.prototype,'value').set.call(i,${q(text)});i.dispatchEvent(new Event(i.tagName==='SELECT'?'change':'input',{bubbles:true}))`)
    const list = () => p.eval(`return document.querySelector('.page.tasks section')?.innerText ?? ''`)
    await p.eval(`[...document.querySelectorAll('.menu button')].find(b=>b.innerText.trim()==='Schedule').click()`)
    await until('the page', async () => /Nothing is scheduled yet/.test(await list()))
    await press('New task'); await until('the box', () => p.eval(`return !!document.querySelector('dialog textarea')`))
    await press('Add', 'dialog'); await until('what is missing', async () => /Say what it should do/.test(await p.eval(`return document.querySelector('dialog .error')?.innerText ?? ''`)))
    await p.shot(path.join(shots, 'schedule-new.png'))
    await p.eval(`[...document.querySelectorAll('dialog .launchers label')].find(l=>l.querySelector('b').innerText==='Other command').querySelector('input').click()`)
    await until('the command', () => p.eval(`return !!document.querySelector('dialog input[placeholder="npm run report"]')`))
    await type('dialog input[placeholder="npm run report"]', 'echo made-by-schedule')
    await type('dialog input[maxlength="80"]', 'Nightly report')
    await type('#folder', shop); await p.key('Enter')
    await type('dialog .times select', 'week')
    await press('Add', 'dialog')
    await until('it in the list', async () => /(Today|Tomorrow|Monday)\s+9:00 AM\s+Nightly report\s+echo made-by-schedule in shop\. Weekdays at 9:00/.test(await list())).catch(async (e) => { throw new Error(`${e.message}: ${await list()} ${await p.eval(`return document.querySelector('dialog')?.innerText`)}`) })
    const [task] = JSON.parse(fs.readFileSync(path.join(home, 'schedule.json'), 'utf8'))
    assert.equal(there(), `--scheduled ${task.id}|Ready|5`)

    // what Windows does when it is time
    execFileSync(EXE, ['--scheduled', task.id], { env })
    await until('its session', async () => /Nightly report/.test(await p.eval(`return document.querySelector('aside nav').innerText`)))
    await until('when it ran', async () => /Ran today at/.test(await list()), 15_000)
    await sleep(300); await p.shot(path.join(shots, 'schedule.png'))
    await press('Show it'); await until('its terminal', () => p.eval(`return [...Array(5).keys()].some(i=>/made-by-schedule/.test(window.shellbayTerminal?.buffer.active.getLine(i)?.translateToString() ?? ''))`))
    // the next run takes its place
    execFileSync(EXE, ['--scheduled', task.id], { env })
    await until('one session', async () => JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.filter((s) => s.open).length === 1 && JSON.parse(fs.readFileSync(path.join(home, 'scheduled', `${task.id}.json`), 'utf8')).length === 2)

    await p.eval(`[...document.querySelectorAll('.menu button')].find(b=>b.innerText.trim()==='Schedule').click()`)
    await p.eval(`document.querySelector('.page.tasks input[role=switch]').click()`); await until('it off', async () => /turned off/.test(await list())); assert.match(there(), /Disabled/)
    await press('⋯'); await until('the menu', () => press('Remove')); await until('the question', () => press('Remove it')); await until('it gone', async () => /Nothing is scheduled yet/.test(await list())); assert.equal(there(), '')

    // the menu can be only icons, and stays so
    const high = () => p.eval(`return document.querySelector('.menu').getBoundingClientRect().height`), before = await high()
    await p.eval(`document.querySelector('[aria-label="Make the menu small"]').click()`)
    await until('a small menu', async () => await high() < 50 && before > 250)
    await p.eval(`document.querySelector('.menu [aria-label="Search"]').click()`); await until('the search', () => p.eval(`return document.querySelector('.tab [aria-selected=true]')?.innerText.trim()==='Search'`))
    await sleep(300); await p.shot(path.join(shots, 'menu-small.png'))
    await p.eval(`document.querySelector('[aria-label="Show the menu"]').click()`); await until('the whole menu', async () => await high() === before)
    p.close()
  } finally { app.killTree(); await endKeeper(home); execFileSync(EXE, ['--drop-schedule'], { env }) }
  assert.equal(execFileSync('powershell', ['-NoProfile', '-Command', `$s=New-Object -ComObject Schedule.Service;$s.Connect();@($s.GetFolder('\\').GetFolders(0)|?{$_.Name -eq '${FOLDER}'}).Count`], { windowsHide: true }).toString().trim(), '0', 'nothing is left in Windows’ schedule')
})
