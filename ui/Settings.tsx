import { Fragment, useEffect, useState, type ReactNode } from 'react'
import type { BetaFeature, Info } from '../shared/bridge.ts'
import { ColorPicker } from './ColorPicker.tsx'
import { AGENT_COLORS, agentColor, by, setAgentColor, useColors } from './colors.ts'
import { agentName } from './store.ts'
import { allAsChat } from './useAsChat.ts'
import { nameOf, newer } from './agentUpdates.ts'
import { setBrowserOn, useStore } from './store.ts'
import { sizeBy, useSize } from './size.ts'

const RESTORE = 'restore'
/** Whether chats and shells that were open come back when shellBay starts. */
export const restores = () => localStorage.getItem(RESTORE) !== '0'

const LOOKING = 'Looking for a newer version.'
type Props = { hidden: boolean; info: Info; fontSize: number; onFont(by: number): void; update: { version: string } | null; onStorage(): void; onSupport(): void; onRenew(): void; onError(text: string): void }

const Line = ({ name, why, children }: { name: string; why?: string; children: ReactNode }) => <label className="option"><span><b>{name}</b>{why && <span>{why}</span>}</span>{children}</label>
export const Switch = ({ on, off, set, label }: { on: boolean | null; off?: boolean; set(on: boolean): void; label?: string }) => <input type="checkbox" role="switch" checked={!!on} disabled={on === null || off} aria-label={label} onChange={(e) => set(e.target.checked)} />
/** Claude waits for its limit by itself unless told not to. shellBay does it for the others. */
const GOES_ON = [['claude', 'Claude', 'Claude waits in the open session. It does not wait by itself for a limit that is more than a day away.'], ['codex', 'Codex', 'shellBay asks it to continue.'], ['copilot', 'Copilot', 'shellBay asks it to continue. A monthly quota is not waited for.']] as const

const GROUP: [number, string][] = [[5, 'Up to 5 messages'], [10, 'Up to 10 messages'], [20, 'Up to 20 messages'], [50, 'Up to 50 messages'], [0, 'Without a limit']]
const SLEEP: [number, string][] = [[0, 'Never'], [15, 'After 15 minutes'], [30, 'After 30 minutes'], [60, 'After 1 hour'], [240, 'After 4 hours']]
export function Settings({ hidden, info, fontSize, onFont, update, onStorage, onSupport, onRenew, onError }: Props) {
  // null in a copy that is not installed
  const [start, setStart] = useState<boolean | null>(null), [menu, setMenu] = useState<boolean | null>(null), [back, setBack] = useState(restores), [chat, setChat] = useState(() => allAsChat()), [looked, setLooked] = useState('')
  // null until it is known. An older part of shellBay that still runs does not know it at all
  const [goesOn, setGoesOn] = useState<Record<string, boolean> | 'old' | null>(null), [age, setAge] = useState<{ version: string; old: boolean } | null>(null)
  useColors()
  // null until the keeper says, and when it is too old to know
  const [sleep, setSleep] = useState<number | null>(null)
  useEffect(() => { if (!hidden) void bay.ask('sleep-after', {}).then((r) => setSleep(r.minutes), () => setSleep(null)) }, [hidden])
  const [group, setGroup] = useState<number | null>(null)
  useEffect(() => { if (!hidden) void bay.ask('group-limit', {}).then((r) => setGroup(r.limit), () => setGroup(null)) }, [hidden])
  const { agents } = useStore(), [auto, setAuto] = useState<boolean | null>(null), [updating, setUpdating] = useState(''), [looking, setLooking] = useState(false)
  useEffect(() => { if (hidden) return; void bay.agentAuto().then(setAuto, () => {}); void bay.agentUpdates().then((list) => { if (!list.length) lookAgents() }, () => {}) }, [hidden])
  const lookAgents = () => { setLooking(true); void bay.agentUpdates(true).finally(() => setLooking(false)) }
  const updateAgent = (agent: string) => { setUpdating(agent); void bay.updateAgent(agent).catch((e) => onError(e?.message ?? `${nameOf(agent)} was not updated`)).finally(() => setUpdating('')) }
  const resumes = (o: object = {}) => void bay.ask('resumes', o).then(setGoesOn, () => setGoesOn('old'))
  useEffect(() => { if (hidden) return; void bay.withWindows().then(setStart, () => {}); void bay.inExplorer().then(setMenu, () => {}); resumes(); void bay.keeperAge().then(setAge, () => {}) }, [hidden])
  return (
    <div className="page settings" hidden={hidden}>
      {age?.old && (
        <section className="renew">
          <h2>Your sessions run on an older version</h2>
          <p>The part of shellBay that keeps your sessions running is still version {age.version}, so fixes since then are not working yet. Restarting it ends every session. Chats continue where they stopped when it starts again, and shells open in their folder.</p>
          <button className="main" onClick={onRenew}>Restart it and continue the chats</button>
        </section>
      )}
      <section>
        <h2>Look</h2>
        <div className="options"><TextSize /></div>
      </section>
      <section>
        <h2>When it starts</h2>
        <div className="options">
          <Line name="Bring back what was open" why="Chats continue where they stopped and shells open in their folder. Commands wait for you, because running one twice can do harm."><Switch on={back} set={(on) => { localStorage.setItem(RESTORE, on ? '1' : '0'); setBack(on) }} /></Line>
          <Line name="Open shellBay when Windows starts" why="It also remembers what is open in other terminals, in case the PC goes off."><Switch on={start} set={(on) => void bay.withWindows(on).then(setStart, () => {})} /></Line>
        </div>
      </section>
      <BetaProgram hidden={hidden} />
      <section>
        <h2>Explorer</h2>
        <div className="options"><Line name="Open Project in shellBay" why="Adds it to the menu when you right-click a folder or the space inside one."><Switch on={menu} set={(on) => void bay.inExplorer(on).then(setMenu, () => {})} /></Line></div>
      </section>
      <section>
        <h2>Agents</h2>
        <div className="options"><Line name="Open agents as a chat" why="Shows messages and a box to type in instead of the terminal. Each session can still be switched."><Switch on={chat} set={(on) => { allAsChat(on); setChat(on) }} /></Line>
          <Line name="Put chats to sleep" why="A Claude or Codex chat that does nothing, with nothing using what it started, stops using memory. It comes back on the same chat, with its servers, when you open it or send it something."><select aria-label="Put chats to sleep" value={sleep ?? ''} disabled={sleep === null} onChange={(e) => void bay.ask('sleep-after', { minutes: +e.target.value }).then((r) => setSleep(r.minutes), (e) => onError(e?.message ?? 'The setting was not saved'))}>
            {sleep !== null && !SLEEP.some(([m]) => m === sleep) && <option value={sleep}>After {sleep} minutes</option>}
            {SLEEP.map(([m, name]) => <option key={m} value={m}>{name}</option>)}
          </select></Line>
          <Line name="Let a group of chats talk on its own" why="Chats that message each other are a group. After this many messages between them with none from you, the next ones wait until you write to one of them."><select aria-label="Let a group of chats talk on its own" value={group ?? ''} disabled={group === null} onChange={(e) => void bay.ask('group-limit', { limit: +e.target.value }).then((r) => setGroup(r.limit), onError)}>
            {group !== null && !GROUP.some(([n]) => n === group) && <option value={group}>Up to {group} messages</option>}
            {GROUP.map(([n, name]) => <option key={n} value={n}>{name}</option>)}
          </select></Line></div>
      </section>
      <section>
        <h2>Agent colors</h2>
        <div className="options">{Object.keys(AGENT_COLORS).map((a) => <div key={a} className="option colored"><span><b className={by(a)}>{agentName({ agent: a as 'claude' })}</b></span><ColorPicker name={agentName({ agent: a as 'claude' })} color={agentColor(a)} onPick={(c) => setAgentColor(a, c)} /></div>)}</div>
      </section>
      <section>
        <h2>Continue when a usage limit resets</h2>
        {goesOn === 'old' && <p className="note">This needs the restart at the top of this page.</p>}
        <div className="options">{GOES_ON.map(([agent, name, why]) => <Line key={agent} name={name} why={why}><Switch on={goesOn && goesOn !== 'old' ? goesOn[agent] ?? true : null} set={(on) => resumes({ agent, on })} /></Line>)}</div>
      </section>
      <section id="agent-updates">
        <h2>Agent updates</h2>
        <div className="options">
          <Line name="Update agents by themselves" why="When an agent has a newer version and none of its sessions is running, shellBay installs it. Otherwise you get a notification."><Switch on={auto} set={(on) => void bay.agentAuto(on).then(setAuto, () => {})} /></Line>
          {agents.map((a) => {
            const out = !!a.latest && newer(a.version, a.latest), name = nameOf(a.agent)
            return (
              <div key={a.agent} className="option">
                <span><b>{name} {a.version}</b><span>{!out ? (a.latest ? 'This is the newest version.' : 'The newest version is not known yet.') : a.busy ? `${a.latest} is out. Close the ${name} sessions to update it.` : `${a.latest} is out.`}</span></span>
                {out && <button disabled={a.busy || !!updating} title={a.busy ? `Close the ${name} sessions first` : undefined} onClick={() => updateAgent(a.agent)}>{updating === a.agent ? 'Updating…' : `Update ${name}`}</button>}
              </div>
            )
          })}
          <div className="option"><span><b>Installed with npm</b><span>Agents installed another way update themselves.</span></span><button disabled={looking} onClick={lookAgents}>{looking ? 'Looking…' : 'Look for agent updates'}</button></div>
        </div>
      </section>
      <section>
        <h2>Terminal and keyboard</h2>
        <div className="options">
          <div className="option"><span><b>Terminal text size</b><span>Only the text in terminals.</span></span><span className="size"><button aria-label="Smaller terminal text" onClick={() => onFont(-1)}>−</button><output>{fontSize}</output><button aria-label="Larger terminal text" onClick={() => onFont(1)}>+</button></span></div>
          <div className="option"><span><b>Shortcuts</b><span>They are in a file that opens in your editor.</span></span><button onClick={() => bay.openKeys()}>Change</button></div>
        </div>
      </section>
      <BrowserSetting />
      <section>
        <h2>History</h2>
        <div className="options"><div className="option"><span><b>Storage</b><span>How long chats are kept, where they are and which projects are saved.</span></span><button onClick={onStorage}>Open</button></div></div>
      </section>
      <section>
        <h2>About</h2>
        <div className="options">
          <div className="option"><span><b>Version {info.version}</b><span>{update ? `Version ${update.version} is ready. Your sessions keep running.` : looked || 'New versions are offered at the top of the window.'}</span></span>{update ? <button className="main" onClick={() => bay.installUpdate()}>Update</button> : <button disabled={looked === LOOKING} onClick={() => { setLooked(LOOKING); void bay.checkUpdate().then((v) => setLooked(v ? '' : 'This is the latest version.'), (e) => setLooked(`It could not look for updates. ${e.message}`)) }}>Check now</button>}</div>
          <div className="option"><span><b>Source code</b><span>shellBay is free and open source.</span></span><button onClick={() => bay.openLink('https://github.com/mattgauzza/shellBay')}>Open GitHub</button></div>
          <div className="option"><span><b>Support shellBay</b></span><button onClick={onSupport}>Donate</button></div>
        </div>
      </section>
    </div>
  )
}

/** How large everything is, in every window. */
function TextSize() {
  const now = useSize()
  return <div className="option"><span><b>Text size</b><span>Makes everything larger or smaller, in all windows. Ctrl and + or - do it too.</span></span><span className="size"><button aria-label="Smaller text" disabled={now <= 90} onClick={() => sizeBy(-1)}>−</button><output>{now}%</output><button aria-label="Larger text" disabled={now >= 150} onClick={() => sizeBy(1)}>+</button></span></div>
}
/** Opens this page at the beta program. */
export const TO_BETA = 'shellbay-beta'
let toBeta = false
export const openBeta = () => { toBeta = true; dispatchEvent(new Event(TO_BETA)) }
/** Features that are still being tried out, as the keeper lists them. Each is off until the person turns it on. */
function BetaProgram({ hidden }: { hidden: boolean }) {
  // null until the keeper says; old when it is from before the program
  const [list, setList] = useState<BetaFeature[] | 'old' | null>(null), [error, setError] = useState(''), { epoch } = useStore()
  // asked again when the keeper comes back, as after an update, which can happen while this page is open
  useEffect(() => { if (!hidden) void bay.ask('beta', {}).then(setList, () => setList('old')) }, [hidden, epoch])
  const installing = Array.isArray(list) && list.some(f => f.empirical?.busy)
  useEffect(() => {
    if (hidden || !installing) return
    let active = true
    const timer = setTimeout(() => void bay.ask('beta', {}).then(
      value => { if (active) setList(value) },
      () => { if (active) setList('old') }
    ), 800)
    return () => { active = false; clearTimeout(timer) }
  }, [hidden, installing, list])
  const connect = (empirical: 'connect' | 'cancel' | 'pricing' | 'disconnect') => {
    setError('')
    void bay.ask('beta', { feature: 'aal', empirical }).then(setList, (e: Error) => setError(e.message))
  }
  // it is in sight once it is there, as the keeper answers a moment later
  useEffect(() => { if (toBeta && list && !hidden) { toBeta = false; document.getElementById('beta-program')?.scrollIntoView({ block: 'start' }) } }, [list, hidden])
  const turn = (feature: string, on: boolean, option?: string) => { setError(''); void bay.ask('beta', { feature, on, option }).then(setList, (e: Error) => setError(e.message)) }
  if (!list?.length) return null
  return (
    <section id="beta-program">
      <h2>Beta program</h2>
      <p className="note">{list === 'old' ? 'This needs the restart at the top of this page.' : 'Try features before they are finished. Each is off until you turn it on, and it can change or go away.'}</p>
      {list !== 'old' && <div className="options">{list.map((f) => <Fragment key={f.key}><Line name={f.title} why={f.what}><Switch on={f.on} set={(on) => turn(f.key, on)} /></Line>
        {!!f.options?.length && <div className="suboptions">
          {f.empirical && <div className="option">
            <span><b>Empirical vocabulary</b><span role={f.empirical.failed ? 'alert' : 'status'}>{f.empirical.busy || f.empirical.failed || f.empirical.upgrade
              ? f.empirical.message : f.empirical.ready ? 'Plan verified. Learning is controlled below.'
              : 'Sign in or create an account. Vocabulary requires Starter or higher. shellBay uses read access to verify your plan and stores a device key on this PC. Basic compression is free.'}</span></span>
            {f.empirical.upgrade && !f.empirical.busy && <button className="link" onClick={() => connect('pricing')}>View plans</button>}
            <button className="link" onClick={() => connect(f.empirical?.busy ? 'cancel' : 'connect')}>{f.empirical.busy ? 'Cancel' : f.empirical.linked ? 'Check plan' : 'Connect Empirical'}</button>
            {f.empirical.linked && !f.empirical.busy && <button className="link" onClick={() => connect('disconnect')}>Disconnect</button>}
          </div>}
          {f.options.map((o) => <Line key={o.key} name={o.title} why={o.what}><Switch on={o.on} off={!o.can} set={(on) => turn(f.key, on, o.key)} /></Line>)}</div>}</Fragment>)}</div>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}

/** The Browser tab: a browser in the side panel that agents can use. */
function BrowserSetting() {
  const { browserOn } = useStore(), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const turn = (on: boolean) => { setBusy(true); setError(''); void setBrowserOn(on).then(setError, (e: Error) => setError(e.message)).finally(() => setBusy(false)) }
  return (
    <section>
      <h2>Browser</h2>
      <div className="options">
        <div className="option"><span><b>Browser tab</b><span>A browser in the side panel that agents can use. Claude and Codex open pages there, read them and click while you watch. Sites you sign in to there stay signed in.</span>{error && <span className="error" role="alert">{error}</span>}</span><button disabled={busy} onClick={() => turn(!browserOn)}>{browserOn ? 'Turn off' : 'Turn on'}</button></div>
      </div>
    </section>
  )
}
