import { useEffect, useState } from 'react'
import type { Stored } from '../shared/bridge.ts'
import { ColorPicker } from './ColorPicker.tsx'
import { colorsOf, setProjectColor, useColors } from './colors.ts'

/** What can be set for one project. */
export function ProjectSettings({ root, name, onClose, onError }: { root: string; name: string; onClose(): void; onError(text: string): void }) {
  const key = root.toLowerCase(), far = root.startsWith('ssh://'), [off, setOff] = useState<string[] | null>(null)
  useColors()
  const look = () => void bay.history('storage').then((s: Stored) => setOff(s.off), () => {})
  useEffect(() => { if (!far) look() }, [])
  const keep = (on: boolean) => { setOff((l) => (on ? l!.filter((r) => r !== key) : [...l!, key])); void bay.history('save-project', { root, on }).then(look, (e) => { onError(e.message); look() }) }
  return (
    <div className="page settings project-settings">
      <header><h1>{name} settings</h1><button onClick={onClose}>Back to the project</button></header>
      <section>
        <h2>Color</h2>
        <p className="soft">For its tabs and its place in the list.</p>
        <ColorPicker name={name} color={colorsOf([key]).get(key)!} onPick={(c) => setProjectColor(key, c)} />
      </section>
      {off && (
        <section>
          <h2>History</h2>
          <div className="options"><label className="option"><span><b>Save what is said in its sessions</b><span>When this is off, only titles and dates are kept from now on.</span></span><input type="checkbox" role="switch" checked={!off.includes(key)} onChange={(e) => keep(e.target.checked)} /></label></div>
        </section>
      )}
    </div>
  )
}
