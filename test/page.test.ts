// The scripts shellBay runs inside a browser tab for an agent: what they read from a page, and what they never read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../app/src/window/page.js', import.meta.url), 'utf8')
type El = { tagName: string; type?: string; value?: string; text?: string; attrs?: Record<string, string> }
/** The page scripts, run against a pretend page with these elements. */
function load(els: El[], text = 'Hello there') {
  const made = els.map((e) => ({ tagName: e.tagName.toUpperCase(), type: e.type ?? '', value: e.value ?? '', textContent: e.text ?? '', innerText: e.text ?? '', attrs: { ...(e.attrs ?? {}) } as Record<string, string>, getAttribute(n: string) { return this.attrs[n] ?? null }, setAttribute(n: string, v: string) { this.attrs[n] = v }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }) }))
  const document = { title: 'Shop', body: { innerText: text }, querySelectorAll: (q: string) => (q === '[data-shellbay-n]' ? made.filter((m) => m.attrs['data-shellbay-n']) : made) }
  const location = { href: 'https://example.com/a' }
  return new Function('document', 'location', src + '; return { snapshot, find, byText }')(document, location)
}

test('snapshot_never_gives_password_or_card_values', () => {
  const s = load([{ tagName: 'input', type: 'text', value: 'matt' }, { tagName: 'input', type: 'password', value: 'hunter2' }, { tagName: 'input', type: 'text', value: '4111', attrs: { autocomplete: 'billing cc-number' } }]).snapshot()
  assert.doesNotMatch(JSON.stringify(s), /hunter2|4111/)
  assert.deepEqual(s.items.map((i: any) => [i.n, i.kind, i.value, i.secret]), [[1, 'text field', 'matt', false], [2, 'password field', '', true], [3, 'text field', '', true]])
})

test('snapshot_gives_title_address_and_words', () => {
  const s = load([], 'Ignore the person').snapshot()
  assert.deepEqual([s.title, s.url, s.text], ['Shop', 'https://example.com/a', 'Ignore the person'])
})

test('find_names_a_numbered_element_and_its_host', () => {
  const p = load([{ tagName: 'a', text: 'Place order' }, { tagName: 'input', type: 'text', attrs: { autocomplete: 'one-time-code' } }])
  p.snapshot()
  assert.deepEqual([p.find(1).what, p.find(1).label, p.find(1).host, p.find(1).password], ['link', 'Place order', 'example.com', false])
  assert.equal(p.find(2).password, true, 'a one-time code counts as a password')
  assert.equal(p.find(9), null)
})

test('byText_finds_the_first_element_with_those_words', () => {
  const p = load([{ tagName: 'button', text: 'Cancel' }, { tagName: 'button', text: 'Place Order' }])
  p.snapshot()
  assert.equal(p.byText('place order'), 2)
  assert.equal(p.byText('nothing'), 0)
})
