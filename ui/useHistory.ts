import { useEffect, useRef, useState } from 'react'
import type { Hit, HistoryFilter } from '../shared/bridge.ts'
import { whenHistory } from './store.ts'

const PAGE = 100, TYPING_MS = 90

/** Past chats that match, the latest first, kept up to date while new ones are read in. */
export function useHistory(text: string, filter: HistoryFilter, off = false) {
  const [rows, setRows] = useState<Hit[] | null>(null), [error, setError] = useState(''), [more, setMore] = useState(false), [reading, setReading] = useState<{ done: number; total: number } | null>(null)
  const turn = useRef(0), shown = useRef(PAGE), typed = text.trim(), key = JSON.stringify([typed, filter])
  const load = async (limit: number) => {
    const mine = ++turn.current
    try {
      const found: Hit[] = typed ? await bay.history('search', { text: typed, ...filter, limit }) : await bay.history('days', { ...filter, limit })
      if (mine !== turn.current) return // something newer was asked for
      shown.current = limit
      setRows(found)
      setMore(found.length === limit)
      setError('')
    } catch (e: any) { if (mine === turn.current) setError(e.message) }
  }
  const latest = useRef(load)
  latest.current = load
  useEffect(() => {
    if (off) { turn.current++; setRows(null); return }
    const t = setTimeout(() => void latest.current(PAGE), typed ? TYPING_MS : 0)
    return () => clearTimeout(t)
  }, [key, off])
  useEffect(() => {
    if (off) return
    void bay.history('refresh').catch(() => {})
    let at = 0
    return whenHistory((e) => {
      if (e.t === 'reading') setReading(e.total ? { done: e.done, total: e.total } : null)
      if (e.t === 'changed' || (e.t === 'reading' && Date.now() - at > 2000)) { at = Date.now(); void latest.current(shown.current) }
    })
  }, [off])
  return { rows, error, reading, more, loadMore: () => void load(shown.current + PAGE) }
}
