import { useEffect, useRef, useState } from 'react'
import type { OutsideTerminal, RecentChat } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'
import { agentName, statusText, whatRuns } from './store.ts'
import { busyText, percentOf, size } from './Usage.tsx'

const EVERY_MS = 3000
type Props = {
  hidden: boolean
  sessions: Session[]
  /** Chats that can be continued here, with their titles. */
  chats: RecentChat[]
  opening: string | null
  onPick(id: string): void
  onResume(c: RecentChat): void
  /** Asks which chat it is, for agents that do not say. */
  onWhich(title: string, folder: string | null): void
  onNew(folder: string): void
  onError(text: string): void
}
type Seen = OutsideTerminal & { percent: number | null }

/** Every terminal that is running, here and outside shellBay. */
export function Live({ hidden, sessions, chats, opening, onPick, onResume, onWhich, onNew, onError }: Props) {
  const [outside, setOutside] = useState<Seen[] | null>(null), before = useRef({ at: 0, cpu: new Map<number, number>() })
  useEffect(() => {
    if (hidden) return
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const at = performance.now(), all = await bay.outside().catch(() => null)
        if (off) return
        if (all) {
          const was = before.current
          setOutside(all.map((t) => ({ ...t, percent: t.load && was.cpu.has(t.pid) ? percentOf(t.load.cpu - was.cpu.get(t.pid)!, at - was.at, t.load.cores) : null })))
          before.current = { at, cpu: new Map(all.flatMap((t) => (t.load ? [[t.pid, t.load.cpu]] : []))) }
        }
      }
      timer = setTimeout(look, EVERY_MS)
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [hidden])
  const running = sessions.filter((s) => s.open && s.endedAt === null)
  const show = (pid: number) => void bay.showWindow(pid).then((ok) => { if (!ok) onError('Its window could not be brought forward') }, (e) => onError(e.message))
  return (
    <div className="page live" hidden={hidden}>
      <section>
        <h2>In shellBay</h2>
        {running.map((s) => (
          <div key={s.id} className="row">
            <i className={`dot ${s.status}`} />
            <div><b>{s.title}</b><span title={s.cwd}>{whatRuns(s)} in {s.cwd}</span></div>
            <em className={s.status}>{statusText(s)}</em>
            <button onClick={() => onPick(s.id)}>Show</button>
          </div>
        ))}
        {!running.length && <p>Nothing is running here.</p>}
      </section>
      <section>
        <h2>Outside shellBay</h2>
        {!outside && <p className="opening"><i className="spin" />Looking</p>}
        {outside?.map((t) => {
          const c = t.chat ? chats.find((x) => x.chatId === t.chat) : undefined, title = c?.title || t.title.replace(/^[^\p{L}\p{N}"'([/~.]+/u, '') || t.name // terminals put a moving sign in front
          return (
            <div key={t.pid} className="row">
              <i className={`dot ${t.working ? 'working' : 'idle'}`} />
              <div>
                <b>{title}</b>
                <span title={t.folder ?? ''}>{t.agent ? agentName({ agent: t.agent }) : t.name}{t.folder && `${t.beganThere ? ', started in' : ' in'} ${t.folder}`}</span>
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
