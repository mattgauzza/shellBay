import { Dialog } from './Dialog.tsx'
import type { Rewind } from './Reading.tsx'

/** Asks before going back to an earlier message, and says what will happen to each file. */
export function RewindDialog({ r, name, onClose, onGo }: { r: Rewind; /** The agent's name. */ name: string; onClose(): void; onGo(): void }) {
  const files = new Map<string, number>()
  for (const c of r.changes) files.set(c.file, (files.get(c.file) ?? 0) + 1)
  const said = r.text.replace(/\s+/g, ' ').trim(), short = said.length > 90 ? `${said.slice(0, 90)}…` : said
  return (
    <Dialog label="Go back to before this message" className="renew rewind" onClose={onClose}>
      <h2>Go back to before this message?</h2>
      <p>A new session starts from the point before “{short}”, with that message in its box so you can change it and send it again. This session stays as it is.</p>
      {files.size > 0 ? (
        <table>
          <thead><tr><th>File</th><th>What happens</th></tr></thead>
          <tbody>{[...files].map(([f, n]) => <tr key={f}><td><b>{f.split(/[\\/]/).pop()}</b><small>{f}</small></td><td>{n === 1 ? `The change ${name} made to it is undone.` : `The ${n} changes ${name} made to it are undone.`}</td></tr>)}</tbody>
        </table>
      ) : <p>{name} changed no files after this message, so no files change.</p>}
      {files.size > 0 && <p>A change is undone only if the file still holds it, so anything written since stays. Changes made by commands it ran are not undone.</p>}
      <div className="buttons"><button onClick={onClose}>Cancel</button><button className="main" data-first onClick={onGo}>Go back</button></div>
    </Dialog>
  )
}
