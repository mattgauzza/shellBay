// Runs inside a browser tab for an agent, never in shellBay's own page. Only function declarations, so it can be evaluated again and again;
// shellBay wraps it as (() => { <this>; return snapshot() })() and the like.

/** Runs in the page: its words and the things that can be clicked or typed in, each numbered. Never reads what is in a password or card field. */
function snapshot() {
  const secret = (e) => e.type === 'password' || (e.getAttribute('autocomplete') || '').split(/\s+/).some((w) => ['cc-number', 'cc-csc', 'one-time-code'].includes(w))
  const kind = (e) => {
    const t = e.tagName.toLowerCase(), role = e.getAttribute('role')
    if (t === 'a' || role === 'link') return 'link'
    if (t === 'button' || role === 'button' || ['submit', 'button', 'reset'].includes(e.type)) return 'button'
    if (t === 'select') return 'list'
    if (t === 'textarea') return 'text box'
    if (e.type === 'checkbox' || e.type === 'radio') return e.type
    if (e.type === 'password') return 'password field'
    return 'text field'
  }
  const items = []
  for (const e of document.querySelectorAll('a[href], button, input, select, textarea, [role=button], [role=link]')) {
    if (e.type === 'hidden') continue
    const r = e.getBoundingClientRect()
    if (!r.width || !r.height) continue
    const n = items.length + 1
    e.setAttribute('data-shellbay-n', String(n))
    const label = (e.getAttribute('aria-label') || e.getAttribute('placeholder') || (e.innerText || e.textContent || '').trim() || e.getAttribute('name') || '').replace(/\s+/g, ' ').slice(0, 80)
    const typed = ['text field', 'text box', 'list'].includes(kind(e)) && !secret(e) ? String(e.value || '').slice(0, 80) : ''
    items.push({ n, kind: kind(e), label, value: typed, secret: secret(e) })
  }
  return { title: document.title, url: location.href, text: document.body ? document.body.innerText : '', items }
}

/** Runs in the page: where numbered element n is, scrolled into view, and what it is. */
function find(n) {
  const e = [...document.querySelectorAll('[data-shellbay-n]')].find((x) => x.getAttribute('data-shellbay-n') === String(n))
  if (!e) return null
  if (e.scrollIntoView) e.scrollIntoView({ block: 'center' })
  const r = e.getBoundingClientRect(), label = (e.getAttribute('aria-label') || (e.innerText || e.textContent || '').trim() || e.getAttribute('placeholder') || '').replace(/\s+/g, ' ').slice(0, 60)
  const t = e.tagName.toLowerCase(), what = t === 'a' ? 'link' : t === 'button' || e.type === 'submit' ? 'button' : e.type === 'password' ? 'password field' : t === 'input' || t === 'textarea' ? 'field' : t
  if (t === 'input' || t === 'textarea') e.focus && e.focus()
  // a card or one-time code field counts as a password: typing in it always asks
  const secret = e.type === 'password' || (e.getAttribute('autocomplete') || '').split(/\s+/).some((w) => ['cc-number', 'cc-csc', 'one-time-code'].includes(w))
  return { n, x: (r.left || 0) + r.width / 2, y: (r.top || 0) + r.height / 2, what, label, password: secret, host: new URL(location.href).host }
}

/** Runs in the page: the number of the first element whose words contain text. */
function byText(text) {
  const want = text.toLowerCase()
  const e = [...document.querySelectorAll('[data-shellbay-n]')].find((x) => (x.getAttribute('aria-label') || x.innerText || x.textContent || '').toLowerCase().includes(want))
  return e ? Number(e.getAttribute('data-shellbay-n')) : 0
}
