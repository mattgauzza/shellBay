import { Dialog } from './Dialog.tsx'

const DONATE = 'https://ko-fi.com/mattgauzza'
export const Heart = () => <svg viewBox="0 0 24 24" aria-hidden><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" /></svg>

/** A note from Matt before anything opens in the browser. */
export function Support({ onClose }: { onClose(): void }) {
  return (
    <Dialog label="Support shellBay" className="support" onClose={onClose}>
      <h2>Support shellBay</h2>
      <p>I made shellBay for free. There's no subscription, no account and no ads.</p>
      <p>If it's useful to you, a donation on Ko-fi helps me keep building it.</p>
      <p className="note">Ko-fi opens in your browser.</p>
      <p><b>Thanks, Matt</b></p>
      <div className="actions">
        <button onClick={onClose}>Not now</button>
        <button className="main" data-first onClick={() => { bay.openLink(DONATE); onClose() }}><Heart />Donate on Ko-fi</button>
      </div>
    </Dialog>
  )
}
