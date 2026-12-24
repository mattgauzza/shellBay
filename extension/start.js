// The token after # tells shellBay which window to keep in its side panel. It goes in the title, where shellBay finds the window.
// When shellBay already has the window, as after Matt switches profile, the page only tells it the window, then closes.
const [token, then] = location.hash.slice(1).split('.')
if (token) {
  document.title = `shellBay ${token}`
  const told = chrome.runtime.sendMessage({ token })
  if (then === 'close') Promise.resolve(told).catch(() => {}).finally(() => chrome.tabs.getCurrent().then((t) => t && chrome.tabs.remove(t.id)))
}
