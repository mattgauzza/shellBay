// The token after # tells shellBay which window to keep in its side panel. It goes in the title, where shellBay finds the window.
const token = location.hash.slice(1)
if (token) { document.title = `shellBay ${token}`; chrome.runtime.sendMessage({ token }) }
