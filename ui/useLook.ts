import { useEffect, useRef, useState } from 'react'
import type { ServerLook } from '../shared/bridge.ts'

const EVERY_MS = 60_000

/** How each server is doing, looked at again every minute while the page is on screen. */
export function useLook(hosts: string[], on: boolean) {
  const [looks, setLooks] = useState<Record<string, ServerLook>>({}), [asking, setAsking] = useState<Set<string>>(new Set())
  const busy = useRef(new Set<string>()), last = useRef(looks)
  last.current = looks
  const look = async (host: string) => {
    if (busy.current.has(host)) return
    busy.current.add(host)
    setAsking(new Set(busy.current))
    const l = await bay.serverLook(host).catch((e): ServerLook => ({ state: 'off', note: e.message, os: null, up: null, cpu: null, memory: null, disk: null, heat: null, restart: false }))
    busy.current.delete(host)
    setAsking(new Set(busy.current))
    setLooks((was) => ({ ...was, [host]: l }))
  }
  useEffect(() => {
    if (!on) return
    // a server that refused is not tried again by itself: many block an address after a few refusals
    const all = () => { if (document.visibilityState === 'visible') for (const h of hosts) if (['on', 'off', undefined].includes(last.current[h]?.state)) void look(h) }
    all()
    const t = setInterval(all, EVERY_MS)
    return () => clearInterval(t)
  }, [on, hosts.join()])
  return { looks, asking, look }
}
