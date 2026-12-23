// Files that come from the clipboard or a drop without a place on disk, such as a picture from the screen, are kept by shellBay first, so an agent can open them.
import { whereAre } from './where.ts'

export async function keepOne(f: File) {
  if (f.size > 50 << 20) throw new Error(`${f.name} is larger than 50 MB. Use the plus button to choose it instead.`)
  const b = new Uint8Array(await f.arrayBuffer())
  let t = ''
  for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return bay.keepFile(f.name || 'picture.png', btoa(t))
}

/** Where these files are, keeping those that are nowhere yet. */
export async function pathsOf(files: File[]): Promise<string[]> { const at = await whereAre(files); return at.length === files.length ? at : Promise.all(files.map(keepOne)) }

/** The files of a paste: those copied in Explorer are where they are, a picture from the screen is kept first. */
export async function pastedPaths(files: File[]): Promise<string[]> {
  const l = await bay.copiedFiles().catch(() => [] as string[]), same = l.length === files.length && files.every((f) => l.some((p) => p.split(/[\\/]/).pop() === f.name))
  return same ? l : Promise.all(files.map(keepOne))
}
