import type { Hit } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { agentName, isAgent } from './store.ts'

/** A chat that another agent can be told about. */
export type Told = { agent: Session['agent']; account?: string | null; chatId: string; title: string; cwd: string }
export const toldOf = (s: Session): Told | null => (isAgent(s) && s.chatId && !s.remote ? { agent: s.agent, account: s.account, chatId: s.chatId, title: s.title, cwd: s.cwd } : null)
export const toldOfPast = (c: Hit): Told | null => (isAgent(c) ? { agent: c.agent, chatId: c.chatId, title: c.title || 'Untitled', cwd: c.cwd } : null)

/** Says where a chat is, so that an agent can look into it. It is one line, because a line end would send it. */
export async function noteOf(t: Told): Promise<string> {
  const file = await bay.transcript(t.agent, t.chatId).catch(() => null)
  return `For background, there's a ${agentName(t)} session called "${t.title}" in ${t.cwd}. Its session ID is ${t.chatId}${file ? ` and its transcript is ${file}. If you need it, read that file from the end.` : '.'}`.replace(/\s+/g, ' ')
}
