// The list follows the page: the part on screen is being read, and the ones above it are done.
const links = [...document.querySelectorAll('nav a')], parts = links.map((a) => document.querySelector(a.hash))
let far = 0
function follow() {
  const line = innerHeight * 0.4, end = scrollY + innerHeight >= document.documentElement.scrollHeight - 4
  const at = end ? parts.length - 1 : Math.max(0, parts.findLastIndex((p) => p.getBoundingClientRect().top <= line))
  far = Math.max(far, at)
  links.forEach((a, i) => { if (i === at) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); a.classList.toggle('read', i !== at && i <= far) })
}
addEventListener('scroll', follow, { passive: true }); addEventListener('resize', follow); follow()

// The download buttons get the installer itself. Without an answer from GitHub they lead to the releases page.
const KEY = 'shellbay-release', kept = (() => { try { return JSON.parse(localStorage.getItem(KEY)) } catch { return null } })()
function show(r) {
  for (const a of document.querySelectorAll('[data-download]')) a.href = r.url
  document.querySelector('[data-version]').textContent = `Version ${r.version}, free and open source, for Windows 11`
}
if (kept && Date.now() - kept.at < 30 * 60_000) show(kept)
else fetch('https://api.github.com/repos/mattgauzza/shellBay/releases/latest').then((r) => (r.ok ? r.json() : null)).then((r) => {
  const file = r?.assets.find((a) => a.name.endsWith('-setup.exe'))
  if (!file) return
  const found = { version: r.tag_name.replace(/^v/, ''), url: file.browser_download_url, at: Date.now() }
  show(found)
  try { localStorage.setItem(KEY, JSON.stringify(found)) } catch { /* it asks again next time */ }
}).catch(() => {})
