/** What the address bar makes of what the person typed: an address when it has a scheme, or a dot and no spaces (made https); otherwise a search with search, which ends where the words go. */
export function address(typed: string, search: string): string {
  const t = typed.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^(about|data|mailto):/i.test(t)) return t
  if (/^localhost(:\d+)?(\/\S*)?$/i.test(t)) return `http://${t}`
  if (/^\S+\.\S+$/.test(t)) return `https://${t}`
  return search + new URLSearchParams({ q: t }).toString().slice(2)
}
