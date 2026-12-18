// Where words are in a text, for finding in a chat.
export const MOST = 2000

/** Where the words are in a text, ignoring case. */
export function spots(text: string, words: string): [number, number][] {
  if (!words) return []
  const t = text.toLowerCase(), w = words.toLowerCase(), out: [number, number][] = []
  for (let i = t.indexOf(w); i >= 0 && out.length < MOST; i = t.indexOf(w, i + w.length)) out.push([i, i + w.length])
  return out
}
