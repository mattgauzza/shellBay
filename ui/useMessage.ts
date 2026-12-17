import { useEffect, useState } from 'react'

const PINS = 'pinned messages', MOST_CHATS = 300, MOST = 50
export type Pin = { at: number; text: string }
const all = (): Record<string, Pin[]> => { try { return JSON.parse(localStorage.getItem(PINS) ?? '{}') } catch { return {} } }
const same = (a: Pin, b: Pin) => a.at === b.at && a.text === b.text

/** The messages of one chat that were pinned, the latest first. */
export function usePins(chat: string) {
  const [pins, setPins] = useState<Pin[]>(() => all()[chat] ?? [])
  useEffect(() => setPins(all()[chat] ?? []), [chat])
  const turn = (m: Pin) => {
    const { [chat]: was = [], ...rest } = all(), p = { at: m.at, text: m.text.slice(0, 20_000) }
    const now = was.some((x) => same(x, p)) ? was.filter((x) => !same(x, p)) : [p, ...was].slice(0, MOST)
    localStorage.setItem(PINS, JSON.stringify(Object.fromEntries([...(now.length ? [[chat, now] as const] : []), ...Object.entries(rest)].slice(0, MOST_CHATS))))
    setPins(now)
  }
  return { pins, turn, has: (m: Pin) => pins.some((x) => same(x, { at: m.at, text: m.text.slice(0, 20_000) })) }
}

/** What a message sounds like, without its marks. Code and addresses are not read out. */
export const spoken = (t: string) => t.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, 'a link').replace(/^\s*[|\-:\s]+$/gm, '').replace(/[`*_#>|~]+/g, ' ').replace(/[ \t]+/g, ' ').trim()

/** Reads one message at a time with a voice of this PC, so what it says is not sent anywhere. */
export function useVoice() {
  const [reading, setReading] = useState<string | null>(null)
  useEffect(() => () => speechSynthesis.cancel(), [])
  const read = (key: string, text: string) => {
    speechSynthesis.cancel()
    if (reading === key) return setReading(null)
    const own = speechSynthesis.getVoices().filter((v) => v.localService), voice = own.find((v) => v.lang === navigator.language) ?? own.find((v) => v.lang.startsWith(navigator.language.slice(0, 2))) ?? own[0]
    // a long text in one piece stops halfway
    const pieces = spoken(text).match(/[^.!?\n]+[.!?\n]*/g) ?? []
    if (!voice || !pieces.length) return
    setReading(key)
    pieces.forEach((t, i) => {
      const u = new SpeechSynthesisUtterance(t)
      u.voice = voice; u.lang = voice.lang
      if (i === pieces.length - 1) u.onend = () => setReading((k) => (k === key ? null : k))
      speechSynthesis.speak(u)
    })
  }
  useEffect(() => { speechSynthesis.getVoices() }, [])
  return { reading, read }
}
