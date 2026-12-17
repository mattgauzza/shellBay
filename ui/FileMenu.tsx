import { useEffect, useState } from 'react'
import type { FileRow } from '../shared/bridge.ts'
import { Menu } from './Menu.tsx'

export type MenuAt = { f: FileRow; x: number; y: number }
type Props = { of: string; at: MenuAt; onOpen(f: FileRow): void; onUsed(f: FileRow): void; onClose(): void; onError(text: string): void }

/** What can be done with a file: open it, choose with what, open its folder. */
export function FileMenu({ of, at: { f, x, y }, onOpen, onUsed, onClose, onError }: Props) {
  const [programs, setPrograms] = useState<{ id: string; name: string }[] | null>(null)
  useEffect(() => { let off = false; bay.programs(of, f.file).then((p) => { if (!off) setPrograms(p) }, () => { if (!off) setPrograms([]) }); return () => { off = true } }, [of, f.file])
  const go = (run: () => void) => () => { onClose(); run() }
  const opened = (p: Promise<string | null>) => void p.then((wrong) => { if (wrong) onError(wrong); else onUsed(f) }, (e) => onError(e.message))
  const item = (name: string, run: () => void, key = name) => <button key={key} role="menuitem" onClick={go(run)}>{name}</button>
  return (
    <Menu name={f.name} x={x} y={y} onClose={onClose} grown={programs}>
      {!f.place && item('Open', () => onOpen(f))}
      {item('Open in Explorer', () => opened(bay.reveal(of, f.file)))}
      {item('Copy path', () => bay.copy(f.file))}
      {!f.place && <>
        <h4>Open with</h4>
        {programs?.map((p) => item(p.name, () => opened(bay.openWith(of, f.file, p.id)), p.id))}
        {item('Another program', () => opened(bay.openWith(of, f.file)))}
      </>}
    </Menu>
  )
}
