// A page is not told where a file that was dropped on it is. It hands the files to shellBay, which says.
let asked = 0
type Webview = { postMessageWithAdditionalObjects?(message: string, objects: File[]): void }

/** Where each file is, in their order. Empty when that cannot be told. */
export function whereAre(files: File[]): Promise<string[]> {
  const w = (window as unknown as { chrome?: { webview?: Webview } }).chrome?.webview
  if (!w?.postMessageWithAdditionalObjects || !files.length) return Promise.resolve([])
  const id = String(++asked)
  return new Promise((done) => {
    const end = (paths: string[]) => { removeEventListener('shellbay-where', got); clearTimeout(late); done(paths) }
    const got = (e: Event) => { const d = (e as CustomEvent<{ id: string; paths: string[] }>).detail; if (d.id === id) end(d.paths) }
    const late = setTimeout(() => end([]), 3000)
    addEventListener('shellbay-where', got)
    // a file that is not on the disk, like a picture from a web page, has no place
    try { w.postMessageWithAdditionalObjects!(`shellbay-where:${id}`, files) } catch { end([]) }
  })
}

/** What a file dragged from shellBay's own lists carries: where it is. */
export const FILE = 'application/x-shellbay-file'

/** Paths as a terminal is given them: those with spaces in quotes, one after another. */
export const typedPaths = (paths: string[]) => paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ')
