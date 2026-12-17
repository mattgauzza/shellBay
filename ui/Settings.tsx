import { useEffect, useState, type ReactNode } from 'react'
import type { Info } from '../shared/bridge.ts'

const RESTORE = 'restore'
/** Whether chats and shells that were open come back when shellBay starts. */
export const restores = () => localStorage.getItem(RESTORE) !== '0'

const LOOKING = 'Looking for a newer version.'
type Props = { hidden: boolean; info: Info; fontSize: number; onFont(by: number): void; update: { version: string } | null; onStorage(): void; onSupport(): void }

const Line = ({ name, why, children }: { name: string; why?: string; children: ReactNode }) => <label className="option"><span><b>{name}</b>{why && <span>{why}</span>}</span>{children}</label>
const Switch = ({ on, set }: { on: boolean | null; set(on: boolean): void }) => <input type="checkbox" role="switch" checked={!!on} disabled={on === null} onChange={(e) => set(e.target.checked)} />

export function Settings({ hidden, info, fontSize, onFont, update, onStorage, onSupport }: Props) {
  // null in a copy that is not installed
  const [start, setStart] = useState<boolean | null>(null), [menu, setMenu] = useState<boolean | null>(null), [back, setBack] = useState(restores), [looked, setLooked] = useState('')
  useEffect(() => { if (hidden) return; void bay.withWindows().then(setStart, () => {}); void bay.inExplorer().then(setMenu, () => {}) }, [hidden])
  return (
    <div className="page settings" hidden={hidden}>
      <section>
        <h2>When it starts</h2>
        <div className="options">
          <Line name="Bring back what was open" why="Chats continue where they stopped and shells open in their folder. Commands wait for you, because running one twice can do harm."><Switch on={back} set={(on) => { localStorage.setItem(RESTORE, on ? '1' : '0'); setBack(on) }} /></Line>
          <Line name="Open shellBay when Windows starts" why="It also remembers what is open in other terminals, in case the PC goes off."><Switch on={start} set={(on) => void bay.withWindows(on).then(setStart, () => {})} /></Line>
        </div>
      </section>
      <section>
        <h2>Explorer</h2>
        <div className="options"><Line name="Open Project in shellBay" why="Adds it to the menu when you right-click a folder or the space inside one."><Switch on={menu} set={(on) => void bay.inExplorer(on).then(setMenu, () => {})} /></Line></div>
      </section>
      <section>
        <h2>Terminal and keyboard</h2>
        <div className="options">
          <div className="option"><span><b>Text size</b></span><span className="size"><button aria-label="Smaller text" onClick={() => onFont(-1)}>−</button><output>{fontSize}</output><button aria-label="Larger text" onClick={() => onFont(1)}>+</button></span></div>
          <div className="option"><span><b>Shortcuts</b><span>They are in a file that opens in your editor.</span></span><button onClick={() => bay.openKeys()}>Change</button></div>
        </div>
      </section>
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
