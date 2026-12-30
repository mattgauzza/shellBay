import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'

type Preview = { original: number; proposed: number; text: string | null; exact: boolean }
type Match = { text: string; score: number }
type Comparison = { problem?: string; matches?: Match[] }
export type InputReport = {
  ready?: boolean; semantic?: boolean; samples?: number
  ticket?: string; result?: Comparison; problem?: string
  enabled: boolean
  stats?: { n: number; skipped: number; shorter: number; original: number; exact: number; edits: number }
  preview?: Preview
}

// Only the open composer can supply a draft. An edit invalidates the preview,
// including any response still in flight. Never replace or submit an attachment.
type Composer = { text: string; replace: (next: string) => void }
const open = new Map<string, Composer>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(f => f())
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }

export function useInputDraft(id: string, text: string, replace: (next: string) => void) {
  useLayoutEffect(() => {
    if (!text) return
    const current = { text, replace }
    open.set(id, current)
    notify()
    return () => { if (open.get(id) === current) { open.delete(id); notify() } }
  }, [id, text, replace])
}

function Related({ id, draft }: { id: string; draft: Composer }) {
  const [request, setRequest] = useState<Composer>()
  const [answer, setAnswer] = useState<Comparison>()
  useEffect(() => {
    if (!request || draft !== request) { setRequest(undefined); setAnswer(undefined); return }
    let gone = false
    let timer: ReturnType<typeof setTimeout>
    const query = async (ticket?: string) => {
      const args = ticket ? { comparison: ticket } : { compareDraft: draft.text.trim() }
      const reply = await bay.ask('aal-shadow', { id, ...args }).catch(() => null) as { input?: InputReport } | null
      if (gone || open.get(id) !== draft) return
      const r = reply?.input
      if (!r?.ticket || (ticket && ticket !== r.ticket)) {
        setAnswer({ problem: r?.problem ?? 'Comparison unavailable.' })
      } else if (r.result) setAnswer(r.result)
      else timer = setTimeout(() => void query(r.ticket), 800)
    }
    void query()
    return () => { gone = true; clearTimeout(timer) }
  }, [id, draft, request])
  if (request !== draft) return <button className="link" onClick={() => setRequest(draft)}>Find similar prompts</button>
  return <div aria-live="polite" className="related-prompts">
    {!answer ? <p>Comparing on this computer…</p> : answer.problem ? <p>{answer.problem}</p>
      : answer.matches?.length ? <>
        <p>Related earlier wording. Check for different details or opposite instructions.</p>
        {answer.matches.map(m => <p key={m.text} style={{ overflowWrap: 'anywhere' }}>{m.text}</p>)}
      </> : <p>No similar prompts found.</p>}
  </div>
}

function DraftCheck({ id, semantic }: { id: string; semantic?: boolean }) {
  const draft = useSyncExternalStore(subscribe, () => open.get(id))
  const [result, setResult] = useState<{ draft: Composer; preview?: Preview }>()
  const [pending, setPending] = useState(false)
  const p = result?.draft === draft ? result?.preview : undefined
  const check = async () => {
    if (!draft || pending) return
    setPending(true)
    try {
      const r = await bay.ask('aal-shadow', { id, preview: draft.text.trim() }) as { input?: InputReport }
      if (open.get(id) === draft) setResult({ draft, preview: r.input?.preview })
    } catch { if (open.get(id) === draft) setResult({ draft }) }
    finally { setPending(false) }
  }
  if (!draft) return <p>Type a plain text draft to preview it here.</p>
  if (new TextEncoder().encode(draft.text).length > 16384) return <p>Draft exceeds the 16 KiB preview limit.</p>
  return <>
    <button className="link" disabled={pending} onClick={check}>Check current draft</button>
    {semantic && <Related id={id} draft={draft} />}
    <div aria-live="polite">
      {result?.draft === draft && !p && <p>Preview unavailable. Try again in a moment.</p>}
      {p && <p>{p.text ? `${p.original} → ${p.proposed} estimated tokens` : `${p.original} estimated tokens. No shorter version found.`}</p>}
      {p?.text && <>
        <p>{p.exact ? 'Includes the key. The original can be rebuilt exactly, but the agent may interpret it differently.' : 'Suggested wording. Check the meaning before using it.'}</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '14em', overflow: 'auto' }}>{p.text}</pre>
        <button className="link" onClick={() => {
          if (p.text && open.get(id) === draft) draft.replace(p.text)
        }}>Use in draft</button>
      </>}
    </div>
  </>
}

/** What this chat's prompts could save, and a look at the one being typed. */
export function PromptSavings({ id, input, paused }: { id: string; input: InputReport; paused: boolean }) {
  const s = input.stats
  if (!s) return null
  const less = s.exact + s.edits
  return <section className="input-trial">
    <h3>Your prompts in this chat</h3>
    {!s.n ? <p>None measured yet.</p> : <>
      <strong className="big">{less ? `You could save ${less.toLocaleString()} ${less === 1 ? 'token' : 'tokens'}` : 'Nothing to save'}</strong>
      <div>Your prompts used {s.original.toLocaleString()} tokens.{less > 0 && ` Shorter ones would use ${(s.original - less).toLocaleString()}.`}</div>
      {less > 0 && <p>{Math.round((100 * s.shorter) / s.n)}% of them ({s.shorter} of {s.n}) could be shorter: {s.exact.toLocaleString()} from repeated text, {s.edits.toLocaleString()} from simpler wording.</p>}
    </>}
    <p>Estimated on this PC. Nothing you type is changed.</p>
    {!!s.skipped && <p>{s.skipped} not measured, as {s.skipped === 1 ? 'it was' : 'they were'} too long or came too fast.</p>}
    {input.semantic && <p>{input.samples ?? 0} earlier prompts of this chat to compare with.</p>}
    {!paused && <DraftCheck id={id} semantic={input.semantic} />}
  </section>
}
