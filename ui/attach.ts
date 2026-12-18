// Files in a message stand as short tags such as [image 1] or [pdf 2] while it is written. When it is sent, a picture goes to the agent on its own, which takes it as a picture, and any other file is named where its tag was.
export type Attached = { tag: string; path: string; picture: boolean }
export type Part = { text: string } | { picture: string }

const PICTURE = /\.(png|jpe?g|gif|webp|bmp)$/i
const TAG = /\[([a-z0-9]{1,8}) (\d{1,3})\]/gi

/** A tag that no other file in the message has, by what the file is. */
export function attach(path: string, had: Attached[]): Attached {
  const picture = PICTURE.test(path), kind = picture ? 'image' : /\.([a-z0-9]{1,8})$/i.exec(path)?.[1].toLowerCase() ?? 'file'
  const n = 1 + Math.max(0, ...had.map((a) => /^\[(\S+) (\d+)\]$/.exec(a.tag)).filter((m) => m?.[1] === kind).map((m) => Number(m![2])))
  return { tag: `[${kind} ${n}]`, path, picture }
}
/** The files whose tag is still in the message. */
export const stillIn = (text: string, all: Attached[]) => all.filter((a) => text.includes(a.tag))

/** The message in the order it is put into the agent's box. A file that is not a picture, or a picture for an agent that cannot take one this way, is named in the words. */
export function partsOf(text: string, all: Attached[], name: (path: string) => string, pictures: boolean): Part[] {
  const out: Part[] = [], words = (t: string) => { const last = out.at(-1); if (last && 'text' in last) last.text += t; else if (t) out.push({ text: t }) }
  let from = 0
  for (const m of text.matchAll(TAG)) {
    const a = all.find((x) => x.tag === m[0])
    if (!a) continue
    words(text.slice(from, m.index))
    if (a.picture && pictures) out.push({ picture: a.path }); else words(name(a.path))
    from = m.index! + m[0].length
  }
  words(text.slice(from))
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
