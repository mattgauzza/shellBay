import type { Said } from '../shared/bridge.ts'

/** When what an agent does now began: the last thing it was told, or the last change that was seen. Null when neither is known, because a wrong time is worse than none. */
export function workingSince(said: Said[], movedAt?: number, seen?: number): number | null {
  return Math.max(said.findLast((x) => x.who === 'you' || x.who === 'other')?.at ?? 0, movedAt || seen || 0) || null
}

/** The last message an agent was told, from the end of its chat. Only the end is read, so one that long work pushed out of it is kept. */
export function lastTold(was: Said | null, said: Said[]): Said | null {
  const t = said.findLast((x) => x.who === 'you' || x.who === 'other')
  return t && (!was || t.at > was.at) ? t : was
}

/** What a turn that is still going has done so far, by kind: "Ran 2 commands, read 1 file". Empty before its first step. */
export function soFar(steps: { tool: string; failed?: boolean }[]): string {
  const n = (tools: string[]) => steps.filter((s) => tools.includes(s.tool)).length
  const of = (k: number, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : '')
  const commands = n(['Bash', 'PowerShell']), read = n(['Read']), edited = n(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']), searched = n(['Grep', 'Glob', 'WebSearch', 'WebFetch'])
  const other = steps.length - commands - read - edited - searched, failed = steps.filter((s) => s.failed).length
  const parts = [commands && `ran ${of(commands, 'command', 'commands')}`, read && `read ${of(read, 'file', 'files')}`, edited && `edited ${of(edited, 'file', 'files')}`, searched && `searched ${of(searched, 'time', 'times')}`, other && `took ${of(other, 'other step', 'other steps')}`, failed && `${failed} failed`].filter(Boolean).join(', ')
  return parts && parts[0].toUpperCase() + parts.slice(1)
}
