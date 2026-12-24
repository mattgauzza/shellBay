// Connects this browser to shellBay on this PC. Chrome starts shellBay's helper when this connects, and keeps this awake while it is connected.
import { makeCommands } from './commands.js'

let port = null
// the last window the start page reported, said again each time this connects: a report made between two tries is not lost
let lastToken = null
const tell = (m) => { try { port && port.postMessage(m) } catch {} }
const run = makeCommands(chrome, tell)

function connect() {
  port = chrome.runtime.connectNative('com.shellbay.browser')
  port.onMessage.addListener(async (m) => {
    try { tell({ id: m.id, result: await run(m) }) } catch (e) { tell({ id: m.id, error: String((e && e.message) || e) }) }
  })
  // shellBay isn't there, or its Browser tab setting is off: it tries again quietly
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; port = null; setTimeout(connect, 2000) })
  tell({ hello: { version: chrome.runtime.getManifest().version } })
  if (lastToken) tell(lastToken)
}

// the start page shellBay opens carries a token, which ties this window to shellBay's side panel
chrome.runtime.onMessage.addListener((m, sender) => { if (m && m.token && sender.tab) { lastToken = { token: { token: m.token, window: sender.tab.windowId } }; tell(lastToken) } })
chrome.windows.onRemoved.addListener((window) => tell({ closed: { window } }))
connect()
