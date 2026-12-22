import { useEffect, useRef, useState } from 'react'
import type { Allow } from '../shared/types.ts'
import type { AskCard } from './engine.ts'

const RUNS = new Set(['Bash', 'PowerShell']), EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

/** What an agent that runs as an engine asks to do, with the answers it takes. */
export function Approval({ card, name, onAnswer }: { card: AskCard; name: string; onAnswer(allow: Allow): void }) {
  const what = RUNS.has(card.tool) ? 'run a command' : EDITS.has(card.tool) ? 'edit a file' : `use ${card.tool}`
  const answers: [Allow, string, string, string][] = [
    ['once', '1', 'Allow', 'Let it do this once'],
    ...(card.always ? [['always', '2', 'Always allow', `Let it do this now, and from now on without asking`] as [Allow, string, string, string]] : []),
    ['deny', '3', 'Deny', `Do not let it. ${name} is told so and goes on`]
  ]
  const answer = useRef(onAnswer); answer.current = onAnswer
  const me = useRef<HTMLElement>(null)
  // a key answers it from its own chat, or from nowhere in particular, unless it is being typed in a field
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return
      const t = e.target as HTMLElement | null
      let chat = me.current?.parentElement ?? null
      while (chat && !chat.querySelector('.composer')) chat = chat.parentElement
      if (t && t !== document.body && !chat?.contains(t)) return
      const field = t?.closest?.('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null
      if (field && field.value) return
      const a = answers.find((x) => x[1] === e.key)
      if (a) { e.preventDefault(); answer.current(a[0]) }
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [card.ask, card.always])
  return (
    <section ref={me} className="asks-you approval" aria-label={`${name} asks`}>
      <h3>{name} asks to {what}</h3>
      {card.about && <pre><code>{card.about}</code></pre>}
      <div>{answers.map(([allow, key, label, title]) => <button key={allow} className={allow === 'deny' ? 'deny' : undefined} title={title} onClick={() => answer.current(allow)}><kbd>{key}</kbd><span>{label}</span></button>)}</div>
    </section>
  )
}

type Question = { question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string }[] }

/** The questions an agent asks, answered by picking or in one's own words. Null skips them. */
export function Questions({ card, name, onAnswer }: { card: AskCard; name: string; onAnswer(answers: Record<string, string> | null): void }) {
  const qs = ((card.input as { questions?: Question[] })?.questions ?? []).filter((q) => q.question)
  const [picked, setPicked] = useState<string[][]>(() => qs.map(() => []))
  const [own, setOwn] = useState<string[]>(() => qs.map(() => ''))
  const answerOf = (i: number) => [...picked[i], ...(own[i].trim() ? [own[i].trim()] : [])].join(', ')
  const ready = qs.length > 0 && qs.every((_, i) => answerOf(i))
  const send = () => { if (ready) onAnswer(Object.fromEntries(qs.map((q, i) => [q.question, answerOf(i)]))) }
  const pick = (i: number, label: string) => {
    const one = !qs[i].multiSelect
    // one question with one answer goes as soon as it is picked
    if (one && qs.length === 1) return onAnswer({ [qs[0].question]: label })
    setPicked((was) => was.map((p, j) => (j !== i ? p : one ? [label] : p.includes(label) ? p.filter((x) => x !== label) : [...p, label])))
    if (one) setOwn((was) => was.map((o, j) => (j === i ? '' : o)))
  }
  return (
    <section className="asks-you approval questions" aria-label={`${name} asks`}>
      <h3>{name} asks you</h3>
      {qs.map((q, i) => (
        <fieldset key={q.question}>
          <legend>{q.question}</legend>
          <div role={q.multiSelect ? 'group' : 'radiogroup'}>
            {(q.options ?? []).map((o) => <button key={o.label} role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={picked[i].includes(o.label)} onClick={() => pick(i, o.label)}><b>{o.label}</b>{o.description && <span>{o.description}</span>}</button>)}
          </div>
          <input placeholder="Or answer in your own words" value={own[i]} onChange={(e) => { const v = e.target.value; setOwn((was) => was.map((o, j) => (j === i ? v : o))); if (!q.multiSelect && v) setPicked((was) => was.map((p, j) => (j === i ? [] : p))) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (qs.length === 1 && own[i].trim()) onAnswer({ [q.question]: own[i].trim() }); else send() } }} />
        </fieldset>
      ))}
      <div className="acts">
        <button className="send" disabled={!ready} title={`Send these answers to ${name}`} onClick={send}>Send answers</button>
        <button className="deny" title={`Do not answer. ${name} is told so and goes on`} onClick={() => onAnswer(null)}>Skip</button>
      </div>
    </section>
  )
}
