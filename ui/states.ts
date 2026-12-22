import type { Session, Status } from '../shared/types.ts'

/** Every state a session can be in. */
export const STATUSES: Status[] = ['needs-you', 'working', 'running', 'quiet', 'done', 'idle', 'ended', 'asleep']
/** The parts of the list by state, and which states each one has. */
export const STATES: [string, (s: Session['status']) => boolean][] = [['Needs you', (s) => s === 'needs-you'], ['Working', (s) => s === 'working'], ['Running', (s) => s === 'running' || s === 'quiet'], ['Idle', (s) => s === 'idle' || s === 'done' || s === 'ended' || s === 'asleep']]
