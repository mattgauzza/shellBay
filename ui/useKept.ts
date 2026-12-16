import { useEffect, useRef, useState } from 'react'
import { whenHistory } from './store.ts'

/** Something the history keeps, read again whenever it changes. */
export function useKept<T>(read: () => Promise<T>, key: unknown) {
  const [value, setValue] = useState<T | null>(null), [error, setError] = useState(''), turn = useRef(0), latest = useRef(read)
  latest.current = read
  const load = () => {
    const mine = ++turn.current
    latest.current().then((v) => { if (mine === turn.current) { setValue(v); setError('') } }, (e) => { if (mine === turn.current) setError(e.message) })
  }
  useEffect(() => {
    load()
    const stop = whenHistory((e) => { if (e.t === 'changed') load() })
    return () => { turn.current = -1e9; stop() }
  }, [key])
  return { value, error, load }
}
