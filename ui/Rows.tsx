import type { OutsideTerminal, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { ELSEWHERE } from './Sidebar.tsx'
import { by } from './colors.ts'
import { agentName, statusText, whatRuns } from './store.ts'
import { titleOf } from './useOutside.ts'
import type { Place } from './useProjects.ts'

export type Opens = { onPick(id: string): void; onWatch(c: RecentChat): void; onShow(t: OutsideTerminal): void }

export const Here = ({ s, onPick }: { s: Session; onPick(id: string): void }) => (
  <button className="one" title={s.cwd} onClick={() => onPick(s.id)}>
    <i className={`dot ${s.status}`} /><b>{s.title}</b><em className={s.status}>{statusText(s)}</em>
    <span><i className={s.remote ? undefined : by(s.agent)}>{whatRuns(s)}</i>{s.status === 'needs-you' && s.note ? `${s.note}` : s.asked && `${s.asked}`}</span>
  </button>
)
/** What is open in other terminals in one project. */
export const Elsewhere = ({ of: p, onWatch, onShow }: { of: Place } & Omit<Opens, 'onPick'>) => <>
  {p.outside.map((c) => (
    <button key={c.chatId} className="one" title={`Look at it, in ${c.cwd}`} onClick={() => onWatch(c)}>
      <i className={`dot ${c.elsewhere === 'working' ? 'working' : 'idle'}`} /><b>{c.title}</b><em className={c.elsewhere}>{c.elsewhere && ELSEWHERE[c.elsewhere]}</em>
      <span><i className={by(c.agent)}>{agentName(c)}</i>{c.auto ? 'Started by a script or schedule' : c.asked && `${c.asked}`}</span>
    </button>
  ))}
  {p.windows.map((t) => (
    <button key={t.pid} className="one" title="Show its window" onClick={() => onShow(t)}>
      <i className={`dot ${t.runs ? 'running' : 'idle'}`} /><b>{t.runs || titleOf(t)}</b><em className={by(t.agent)}>{t.agent ? agentName({ agent: t.agent }) : t.name}</em>
    </button>
  ))}
</>
