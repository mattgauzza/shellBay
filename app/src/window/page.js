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
    if (t === 'textarea' || e.isContentEditable) return 'text box'
    if (e.type === 'file') return 'file field'
    if (['tab', 'menuitem', 'option', 'checkbox', 'switch', 'radio'].includes(role)) return role
    if (e.type === 'checkbox' || e.type === 'radio') return e.type
    if (e.type === 'password') return 'password field'
    return 'text field'
  }
  const items = []
  for (const e of document.querySelectorAll('a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch], [role=radio], [contenteditable=""], [contenteditable=true]')) {
    if (e.type === 'hidden') continue
    const r = e.getBoundingClientRect()
    // a page often hides its file field behind a button of its own
    if ((!r.width || !r.height) && e.type !== 'file') continue
    const n = items.length + 1
    e.setAttribute('data-shellbay-n', String(n))
    const label = (e.getAttribute('aria-label') || e.getAttribute('placeholder') || (e.innerText || e.textContent || '').trim() || e.getAttribute('name') || '').replace(/\s+/g, ' ').slice(0, 80)
    const typed = ['text field', 'text box', 'list'].includes(kind(e)) && !secret(e) ? String(e.value || '').slice(0, 80) : ''
    const options = e.tagName === 'SELECT' ? [...e.options].slice(0, 30).map((o) => o.text.trim().slice(0, 60)) : undefined
    const on = e.checked === true || ['aria-checked', 'aria-selected'].some((a) => e.getAttribute(a) === 'true')
    items.push({ n, kind: kind(e), label, value: e.tagName === 'SELECT' ? (e.selectedOptions[0]?.text ?? '').trim().slice(0, 60) : typed, secret: secret(e), options, on })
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

/** Runs in the page: picks an option of list n by its words. Gives what was picked, or the options there are. */
function choose(n, option) {
  const e = [...document.querySelectorAll('[data-shellbay-n]')].find((x) => x.getAttribute('data-shellbay-n') === String(n))
  if (!e || e.tagName !== 'SELECT') return { not: true }
  const want = option.trim().toLowerCase(), all = [...e.options], words = (o) => o.text.trim().toLowerCase()
  const o = all.find((o) => words(o) === want) ?? all.find((o) => o.value.toLowerCase() === want) ?? all.find((o) => words(o).includes(want))
  if (!o || o.disabled) return { options: all.filter((o) => !o.disabled).slice(0, 30).map((o) => o.text.trim()) }
  // a framework that watches the list hears it only through the browser's own setter
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex').set.call(e, o.index)
  for (const t of ['input', 'change']) e.dispatchEvent(new Event(t, { bubbles: true }))
  return { chose: o.text.trim() }
}

/** Runs in the page: scrolls the page, or the largest part of it that scrolls, and says where it is. */
function scroll(to) {
  const page = document.scrollingElement ?? document.documentElement
  const area = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height }
  const moves = (e) => e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY)
  const e = page.scrollHeight > innerHeight + 4 ? page : [...document.querySelectorAll('body *')].filter(moves).sort((a, b) => area(b) - area(a))[0] ?? page
  const high = e === page ? innerHeight : e.clientHeight
  e.scrollTo({ top: { top: 0, bottom: e.scrollHeight, up: e.scrollTop - high * 0.85, down: e.scrollTop + high * 0.85 }[to], behavior: 'instant' })
  return { at: Math.round(e.scrollTop), end: Math.max(0, Math.round(e.scrollHeight - high)) }
}

/** Runs in the page: what a key would go to. */
function focused() {
  const e = document.activeElement, what = !e || e === document.body ? 'the page' : (e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.getAttribute('name') || e.innerText || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 60)
  return { what, host: new URL(location.href).host }
}

/** Runs in the page: whether it shows these words. */
function shows(text) { return (document.body?.innerText ?? '').toLowerCase().includes(text.toLowerCase()) }
