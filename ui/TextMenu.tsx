import { useEffect, useState } from 'react'
import { Menu } from './Menu.tsx'

type Item = [string, () => void]
/** What right-clicking offers where nothing else in shellBay has a menu of its own: on a link, on chosen words, in a box you type in. */
export function itemsAt(target: Element, chosen: string): Item[] {
  const box = target.closest('textarea, input:not([type=checkbox]):not([type=radio]):not([type=button])') as HTMLTextAreaElement | HTMLInputElement | null
  if (box && !box.readOnly && !box.disabled) {
    const some = box.selectionStart !== box.selectionEnd
    return [
      ...(some ? [['Cut', () => { bay.copy(box.value.slice(box.selectionStart!, box.selectionEnd!)); box.focus(); document.execCommand('delete') }], ['Copy', () => bay.copy(box.value.slice(box.selectionStart!, box.selectionEnd!))]] as Item[] : []),
      ['Paste', () => void bay.paste().then((t) => { if (t) { box.focus(); document.execCommand('insertText', false, t) } })],
      ['Select all', () => { box.focus(); box.select() }],
    ]
  }
  const link = (target.closest('a[href]') as HTMLAnchorElement | null)?.getAttribute('href'), said = target.closest('.reading-view article')
  const words = said?.querySelector(':scope > :not(footer)') ? [...said.children].filter((c) => c.tagName !== 'FOOTER').map((c) => (c as HTMLElement).innerText).join('\n\n').trim() : ''
  return [
    ...(chosen ? [['Copy', () => bay.copy(chosen)]] as Item[] : []),
    ...(link && /^https?:/i.test(link) ? [['Copy link', () => bay.copy(link)], ['Open link', () => bay.openLink(link)]] as Item[] : []),
    ...(words ? [['Copy message', () => bay.copy(words)]] as Item[] : []),
  ]
}

/** The window turns off the browser's own right-click menu, so this stands in for it. */
export function TextMenu() {
  const [at, setAt] = useState<{ x: number; y: number; items: Item[] } | null>(null)
  useEffect(() => {
    const open = (e: MouseEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element)) return
      const items = itemsAt(e.target, getSelection()?.toString().trim() ?? '')
      if (!items.length) return
      e.preventDefault(); setAt({ x: e.clientX, y: e.clientY, items })
    }
    addEventListener('contextmenu', open)
    return () => removeEventListener('contextmenu', open)
  }, [])
  return at && <Menu name="Text" x={at.x} y={at.y} onClose={() => setAt(null)}>{at.items.map(([name, go]) => <button key={name} role="menuitem" onClick={() => { setAt(null); go() }}>{name}</button>)}</Menu>
}
