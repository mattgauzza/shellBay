// A chat's own terminal, on the same chat. What it does now is stopped first, because the terminal starts it again.
import type { Session } from '../shared/types.ts'
import { current } from './store.ts'

export const working = (s: Session) => s.endedAt === null && (s.status === 'working' || s.status === 'quiet')

export async function toTerminal(s: Session) {
  if (working(s)) {
    await bay.stop(s.id)
    for (const end = Date.now() + 15_000; Date.now() < end && current().sessions.find((x) => x.id === s.id)?.status === 'working'; ) await new Promise((r) => setTimeout(r, 150))
  }
  await bay.ask('mode', { id: s.id, engine: false })
}
