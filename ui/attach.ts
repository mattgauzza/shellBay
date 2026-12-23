// Files in a message stand as short tags such as [image 1] or [pdf 2] while it is written. When it is sent, a picture goes to the agent on its own, which takes it as a picture, and any other file is named where its tag was.
export type Attached = { tag: string; path: string; picture: boolean; /** The words of an earlier answer, for a quote. */ quote?: string }
export type Part = { text: string } | { picture: string }

const PICTURE = /\.(png|jpe?g|gif|webp|bmp)$/i
const TAG = /\[([a-z0-9]{1,8}) (\d{1,3})\]/gi

/** A tag that no other file in the message has, by what the file is. */
export function attach(path: string, had: Attached[]): Attached {
  const picture = PICTURE.test(path), kind = picture ? 'image' : /\.([a-z0-9]{1,8})$/i.exec(path)?.[1].toLowerCase() ?? 'file'
  const n = 1 + Math.max(0, ...had.map((a) => /^\[(\S+) (\d+)\]$/.exec(a.tag)).filter((m) => m?.[1] === kind).map((m) => Number(m![2])))
  return { tag: `[${kind} ${n}]`, path, picture }
}
/** A quote of an earlier answer, as the next [quote N]. */
export function attachQuote(text: string, had: Attached[]): Attached {
  const n = 1 + Math.max(0, ...had.filter((a) => a.quote !== undefined).map((a) => Number(/(\d+)\]$/.exec(a.tag)?.[1] ?? 0)))
  return { tag: `[quote ${n}]`, path: '', picture: false, quote: text.trim() }
}
const HEAD = ' is from your earlier reply:\n"""\n'
/** A message as read back from the chat, with the quotes it carried apart from what was said. */
export function quotesIn(text: string): { said: string; quotes: { tag: string; text: string }[] } {
  const quotes: { tag: string; text: string }[] = []
  const said = text.replace(/\n\n(\[quote \d{1,3}\]) is from your earlier reply:\n"""\n([\s\S]*?)\n"""(?=\n\n\[quote \d|$)/g, (_, tag: string, q: string) => { quotes.push({ tag, text: q }); return '' })
  return { said: said.trim(), quotes }
}

/** The files whose tag is still in the message. */
export const stillIn = (text: string, all: Attached[]) => all.filter((a) => text.includes(a.tag))

/** The message in the order it is put into the agent's box. A file that is not a picture, or a picture for an agent that cannot take one this way, is named in the words. */
export function partsOf(text: string, all: Attached[], name: (path: string) => string, pictures: boolean): Part[] {
  const out: Part[] = [], words = (t: string) => { const last = out.at(-1); if (last && 'text' in last) last.text += t; else if (t) out.push({ text: t }) }
  let from = 0
  const quoted: Attached[] = []
  for (const m of text.matchAll(TAG)) {
    const a = all.find((x) => x.tag === m[0])
    if (!a) continue
    words(text.slice(from, m.index))
    // the tag stays where it is, and the whole quote goes under the message
    if (a.quote !== undefined) { words(a.tag); if (!quoted.includes(a)) quoted.push(a) }
    else if (a.picture && pictures) out.push({ picture: a.path }); else words(name(a.path))
    from = m.index! + m[0].length
  }
  words(text.slice(from))
  for (const q of quoted) words(`\n\n${q.tag}${HEAD}${q.quote}\n"""`)
  // what is only space between two pictures is not worth a paste of its own
  return out.filter((p) => !('text' in p) || p.text.trim())
}
/** The words of a message without its tags, to find it again in the chat. */
export const wordsOf = (text: string) => text.split(TAG).filter((_, i) => i % 3 === 0).map((t) => t.trim()).filter(Boolean)

/** A sent message with each tag as the file it stands for. A tag with no file stays text. */
export function tagged(text: string, all: Attached[]): ({ text: string } | { file: Attached })[] {
  const out: ({ text: string } | { file: Attached })[] = []
  let from = 0
  for (const m of text.matchAll(TAG)) {
    const file = all.find((a) => a.tag === m[0])
    if (!file) continue
    if (m.index > from) out.push({ text: text.slice(from, m.index) })
    out.push({ file }); from = m.index + m[0].length
  }
  if (from < text.length || !out.length) out.push({ text: text.slice(from) })
  return out
}

/** Backspace (back) or Delete at "at" next to or inside a tag takes the whole tag, and what it stands for. Null when the key is an ordinary one there. */
/** Where an arrow key takes the caret when it would go into a tag: to the tag's other side. Null when it is not at a tag. */
export function overTag(text: string, at: number, all: Attached[], left: boolean): number | null {
  for (const m of text.matchAll(TAG)) {
    const from = m.index, to = from + m[0].length
    if (!all.some((a) => a.tag === m[0])) continue
    if (left && at > from && at <= to) return from
    if (!left && at >= from && at < to) return to
  }
  return null
}
export function cutTag(text: string, at: number, all: Attached[], back: boolean, word = false): { text: string; at: number; files: Attached[] } | null {
  // a word at a time first passes the spaces between the caret and the tag, which go with it
  const near = !word ? at : back ? text.slice(0, at).trimEnd().length : text.length - text.slice(at).trimStart().length
  for (const m of text.matchAll(TAG)) {
    const from = m.index, to = from + m[0].length, file = all.find((a) => a.tag === m[0])
    if (!file || (back ? near <= from || near > to : near < from || near >= to)) continue
    const [cutFrom, cutTo] = back ? [from, Math.max(to, at)] : [Math.min(from, at), to]
    return { text: text.slice(0, cutFrom) + text.slice(cutTo), at: cutFrom, files: all.filter((a) => a !== file) }
  }
  return null
}
