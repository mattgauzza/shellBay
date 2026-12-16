const LONGEST = 4000
// a path with a folder or an extension, then an optional :line or :line:column
const FILE = /(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|[\\/])?(?:[\w@.+-]{1,120}[\\/]){0,40}[\w@+-][\w@.+-]{0,120}\.[A-Za-z]\w{0,9}(?::\d{1,7}(?::\d{1,5})?)?(?![\w\\/])/g

/** Text in a line that looks like a file on this PC. Whether it exists is checked separately. */
export function findFiles(line: string): { text: string; start: number; end: number }[] {
  if (line.length > LONGEST) return []
  const out = []
  for (const m of line.matchAll(FILE)) {
    const before = line.slice(0, m.index)
    if (/(?:[a-z][a-z0-9+.-]*:\/\/|\\\\|\/\/)\S*$/i.test(before) || /[\w\\/]$/.test(before) || /^[\\/]{2}/.test(m[0])) continue
    out.push({ text: m[0], start: m.index, end: m.index + m[0].length })
  }
  return out
}
