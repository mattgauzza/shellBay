import './bay.ts'
import '@fontsource-variable/hanken-grotesk'
import '@xterm/xterm/css/xterm.css'
import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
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

void bay.info().then((info) => createRoot(document.getElementById('root')!).render(<Guard><App info={info} /></Guard>))
