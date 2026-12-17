import type { Program, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { Programs } from './Programs.tsx'
import { by } from './colors.ts'
import { agentName, statusText, whatRuns } from './store.ts'
import { titleOf, useOutside } from './useOutside.ts'
import { busyText, size } from './Usage.tsx'

type Props = {
  hidden: boolean
  sessions: Session[]
  /** Chats that can be continued here, with their titles. */
  chats: RecentChat[]
  opening: string | null
  programs: Program[]; onPrograms(): void; onProgram(p: Program): void
  onPick(id: string): void
  onResume(c: RecentChat): void
  /** Asks which chat it is, for agents that do not say. */
  onWhich(title: string, folder: string | null): void
  onNew(folder: string): void
  onError(text: string): void
}

/** Every terminal that is running, here and outside shellBay. */
export function Live({ hidden, sessions, chats, opening, programs, onPrograms, onProgram, onPick, onResume, onWhich, onNew, onError }: Props) {
  const outside = useOutside(hidden)
  const running = sessions.filter((s) => s.open && s.endedAt === null)
  const show = (pid: number) => void bay.showWindow(pid).then((ok) => { if (!ok) onError('Its window could not be brought forward') }, (e) => onError(e.message))
  return (
    <div className="page live" hidden={hidden}>
      <section>
        <h2>In shellBay</h2>
        {running.map((s) => (
          <div key={s.id} className="row">
            <i className={`dot ${s.status}`} />
            <div><b>{s.title}</b><span title={s.cwd}><i className={s.remote ? undefined : by(s.agent)}>{whatRuns(s)}</i> in {s.cwd}</span></div>
            <em className={s.status}>{statusText(s)}</em>
            <button onClick={() => onPick(s.id)}>Show</button>
          </div>
        ))}
        {!running.length && <p>Nothing is running here.</p>}
      </section>
      {programs.length > 0 && (
        <section>
          <h2>In the background</h2>
          <Programs all={programs} onOpen={onProgram} onChange={onPrograms} onError={onError} />
          <p className="soft">Agents started most of these. One that a chat is waiting for ends with the chat, and the rest go on.</p>
        </section>
      )}
      <section>
        <h2>Outside shellBay</h2>
        {!outside && <p className="opening"><i className="spin" />Looking</p>}
        {outside?.map((t) => {
          const c = t.chat ? chats.find((x) => x.chatId === t.chat) : undefined, title = c?.title || t.runs || titleOf(t)
          return (
            <div key={t.pid} className="row">
              <i className={`dot ${t.working ? 'working' : 'idle'}`} />
              <div>
                <b>{title}</b>
                <span title={t.folder ?? ''}><i className={by(t.agent)}>{t.agent ? agentName({ agent: t.agent }) : t.name}</i>{t.folder && `${t.beganThere ? ', started in' : ' in'} ${t.folder}`}</span>
              </div>
              <em>{t.working ? 'Working' : ''} {t.load && busyText({ percent: t.percent, memory: size(t.load.memory), processes: t.load.processes })}</em>
              {t.window && <button onClick={() => show(t.pid)}>Show its window</button>}
              {c ? <button disabled={t.working || opening === c.chatId} title={t.working ? 'It can be moved when it is done' : undefined} onClick={() => onResume(c)}>{opening === c.chatId ? 'Opening' : 'Continue here'}</button>
                : t.agent && t.agent !== 'claude' ? <button onClick={() => onWhich(title, t.folder)}>Continue here</button>
                : !t.agent && t.folder && <button onClick={() => onNew(t.folder!)}>New session there</button>}
            </div>
          )
        })}
        {outside && !outside.length && <p>No other terminals are open.</p>}
        <p className="soft">What is on their screens cannot be shown here. Claude, Codex and Copilot chats can continue in shellBay. You can also drag a terminal onto the list.</p>
      </section>
    </div>
  )
}
