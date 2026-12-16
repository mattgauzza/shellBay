const CODES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b./g
const TRICKS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** Text from a session, made safe for a title or notification: one plain line, at most `max` characters. */
export function cleanLine(text: string, max: number): string {
  const line = text.slice(0, 20_000).replace(CODES, '').replace(TRICKS, '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const chars = [...line]
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : line
}
