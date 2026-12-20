// How the projects in the side list are ordered. Kept on this PC.
import { useState } from 'react'

/** "activity" puts what needs you and then the latest on top. "yours" is the order the person dragged them into. "state" lists sessions by what they are doing instead of by project. */
export type Mode = 'activity' | 'yours' | 'name' | 'groups' | 'state'
export type Group = { id: string; name: string }
export type SideOrder = {
  mode: Mode
  /** Projects that are always on top, in this order. */
  pinned: string[]
  /** The order the person chose, for "yours". */
  order: string[]
  groups: Group[]
  /** Which group each project is in. */
  member: Record<string, string>
}
export const MODES: Record<Mode, [name: string, about: string]> = {
  activity: ['Latest activity', 'What needs you, then the project something last happened in'],
  yours: ['Your order', 'Drag projects where you want them. They stay there'],
  name: ['A to Z', 'By project name'],
  groups: ['Your groups', 'Sections you name, with projects dragged into them'],
  state: ['By state', 'Sessions from every project, by what they are doing']
}
const KEY = 'side order', NONE: SideOrder = { mode: 'activity', pinned: [], order: [], groups: [], member: {} }

export function readOrder(): SideOrder {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? 'null'); return v && typeof v === 'object' && v.mode in MODES ? { ...NONE, ...v } : NONE } catch { return NONE }
}

/** A part of the list: a group with its name, or the projects without a heading. */
export type Section<T> = { id: string; name: string | null; places: T[] }
type Named = { key: string; name: string }

/** The projects in the order chosen. "Places" come in the order of latest activity. */
export function arrange<T extends Named>(places: T[], o: SideOrder): Section<T>[] {
  const pins = o.pinned.flatMap((k) => places.filter((p) => p.key === k)), rest = places.filter((p) => !o.pinned.includes(p.key))
  const top: Section<T>[] = pins.length ? [{ id: 'pinned', name: o.mode === 'groups' ? 'Pinned' : null, places: pins }] : []
  if (o.mode === 'name') return [...top, { id: 'all', name: null, places: [...rest].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })) }]
  if (o.mode === 'yours') {
    // a project that is new to the list comes first, where it is seen
    const at = (p: T) => o.order.indexOf(p.key)
    return [...top, { id: 'all', name: null, places: [...rest.filter((p) => at(p) < 0), ...rest.filter((p) => at(p) >= 0).sort((a, b) => at(a) - at(b))] }]
  }
  if (o.mode === 'groups') {
    const known = new Set(o.groups.map((g) => g.id)), of = (p: T) => (known.has(o.member[p.key]) ? o.member[p.key] : '')
    const groups = o.groups.map((g) => ({ id: g.id, name: g.name, places: rest.filter((p) => of(p) === g.id) }))
    return [...top, ...groups, { id: 'other', name: o.groups.length ? 'Other projects' : null, places: rest.filter((p) => !of(p)) }]
  }
  return [...top, { id: 'all', name: null, places: rest }]
}

/** "Key" moved to just before "before", or to the end. "Seen" is the order the list shows now, so what was never placed keeps its place. */
export function moved(seen: string[], key: string, before: string | null): string[] {
  const l = seen.filter((k) => k !== key), i = before === null ? -1 : l.indexOf(before)
  l.splice(i < 0 ? l.length : i, 0, key)
  return l
}

/** The way the side list is ordered, and ways to change it. */
export function useSideOrder() {
  const [o, setO] = useState(readOrder)
  const change = (f: (o: SideOrder) => SideOrder) => setO((was) => { const now = f(was); localStorage.setItem(KEY, JSON.stringify(now)); return now })
  return {
    order: o,
    setMode: (mode: Mode) => change((x) => ({ ...x, mode })),
    pin: (key: string, on: boolean) => change((x) => ({ ...x, pinned: on ? [...x.pinned.filter((k) => k !== key), key] : x.pinned.filter((k) => k !== key) })),
    /** Places a project before another, as the list is seen now. In "groups" it also joins that one's group. */
    place: (seen: string[], key: string, before: string | null, group?: string) => change((x) => ({ ...x, order: moved(seen, key, before), member: group === undefined ? x.member : { ...x.member, [key]: group } })),
    join: (key: string, group: string) => change((x) => ({ ...x, member: { ...x.member, [key]: group } })),
    addGroup: (name: string, key?: string) => { const id = `g${Date.now().toString(36)}`; change((x) => ({ ...x, groups: [...x.groups, { id, name }], member: key ? { ...x.member, [key]: id } : x.member })); return id },
    renameGroup: (id: string, name: string) => change((x) => ({ ...x, groups: x.groups.map((g) => (g.id === id ? { ...g, name } : g)) })),
    dropGroup: (id: string) => change((x) => ({ ...x, groups: x.groups.filter((g) => g.id !== id), member: Object.fromEntries(Object.entries(x.member).filter(([, g]) => g !== id)) }))
  }
}
