import { useEffect, useState } from 'react'
import type { FilesView, ShownFile } from '../shared/bridge.ts'
import type { Session } from '../shared/types.ts'

const EVERY_MS = 3000, OPENED = 'files opened', KEPT = 300
/** The last look at each chat, shown at once when it is opened again. */
const before = new Map<string, FilesView>()
/** When each file was last opened from here, so that one the agent brings up again counts as new again. */
const read = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(OPENED) ?? '{}') } catch { return {} } }

/** The files of the session on screen. With the panel closed they are only looked at when the agent did something. */
export function useFiles(s: Session | null, open: boolean) {
  const id = s?.id, key = s && !s.remote ? `${id} ${s.chatId}` : '', [view, setView] = useState<FilesView | null>(before.get(key) ?? null), [opened, setOpened] = useState(read)
  useEffect(() => {
    setView(before.get(key) ?? null)
    if (!key) return
    let off = false, timer: ReturnType<typeof setTimeout>
    const look = async () => {
      if (document.visibilityState === 'visible') {
        const v = await bay.files(id!).catch(() => null)
        if (off) return
        if (v) { before.set(key, v); setView(v) }
      }
      if (open) timer = setTimeout(look, EVERY_MS) // after the answer, so a slow one never piles up
    }
    void look()
    return () => { off = true; clearTimeout(timer) }
  }, [key, open, open ? '' : s?.status])
  const isNew = (f: ShownFile) => f.latest && !((opened[f.file.toLowerCase()] ?? -1) >= f.said)
  const markOpened = (file: string) => {
    const now = Object.fromEntries(Object.entries({ ...read(), [file.toLowerCase()]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, KEPT))
    localStorage.setItem(OPENED, JSON.stringify(now)); setOpened(now)
  }
  return { view, isNew, markOpened, waiting: view?.shown.filter(isNew).length ?? 0 }
}
export type Files = ReturnType<typeof useFiles>
