import type { RecentChat } from '../shared/bridge.ts'
import type { Was } from './Cut.tsx'
import { canMove } from './Gather.tsx'

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** Offers what was open when the PC or shellBay stopped, for every project or for one. */
export function WasOpen({ all, project = false, opening, onChoose, onAll }: { all: Was[]; project?: boolean; opening: string | null; onChoose(): void; onAll(): void }) {
  if (!all.length) return null
  const projects = new Set(all.map((w) => w.root.toLowerCase())).size, busy = all.filter((w) => w.working).length
  return (
    <section className="was-open" role="status">
      <div>
        <h2>Reopen what you had open{project && ' here'}?</h2>
        <p>{many(all.length, 'session')}{!project && ` in ${many(projects, 'project')}`} stopped when the PC or shellBay did.{busy > 0 && ` ${busy} ${busy === 1 ? 'was' : 'were'} still working.`}</p>
      </div>
      <button onClick={onChoose}>Choose</button>
      <button className="main" disabled={!!opening} onClick={onAll}>{all.length === 1 ? 'Reopen it' : 'Reopen all'}</button>
    </section>
  )
}

/** Offers to move the chats that are open in other terminals. One that works now or that a script started is not counted. */
export function MoveHere({ chats, onMove }: { chats: RecentChat[]; onMove(): void }) {
  const n = chats.filter(canMove).length
  return n ? <button onClick={onMove} title="They go on in shellBay where they left off, and their old windows close. You choose which">Move {many(n, 'chat')} into shellBay</button> : null
}
