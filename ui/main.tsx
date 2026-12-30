import './bay.ts'
import '@fontsource-variable/hanken-grotesk'
import '@xterm/xterm/css/xterm.css'
import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { BrowserWindow } from './Browser.tsx'
import { startColors } from './colors.ts'
import { startSize } from './size.ts'
import './style.css'

/** A fault in the window must not leave it empty. The sessions are not affected, because the keeper has them. */
class Guard extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    const again = () => { localStorage.clear(); location.reload() } // what was on screen may be the cause
    return <div className="empty fault"><h2>The window ran into a problem</h2><p>Your sessions are still running. {this.state.error.message}</p><button className="main" onClick={again}>Show the window again</button></div>
  }
}

// the mark around what has the keyboard is for those who move with Tab. A click or typing does not show it
addEventListener('keydown', (e) => { if (e.key === 'Tab' && !(e.target as Element).closest?.('.xterm')) document.documentElement.dataset.keys = '' }, true)
addEventListener('pointerdown', () => { delete document.documentElement.dataset.keys }, true)

startColors()
startSize()
// a file let go anywhere else is not opened in the window
addEventListener('dragover', (e) => { if (!e.defaultPrevented && e.dataTransfer?.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'none' } })
addEventListener('drop', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() })
void bay.info().then((info) => createRoot(document.getElementById('root')!).render(<Guard>{info.browser ? <BrowserWindow /> : <App info={info} />}</Guard>))
