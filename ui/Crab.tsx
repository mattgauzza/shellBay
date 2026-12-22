// A small hermit crab that scuttles beside the step an agent is on. Drawn in pixels, two leg positions
const COLOR: Record<string, string> = { s: '#c98b5a', S: '#8a5a3a', b: '#ffb067', c: '#ff8f4a', w: '#f3d2b0', l: '#ffb067' }
const BODY = [
  '....sss.....w.w.',
  '..sswwss....b.b.',
  '.sswSSwss...b.b.',
  '.swSssSwsbbbbbb.',
  'sswSsSswsbbbbbcc',
  'sssSSSssbbbbbbc.',
  '.ssssssssbbbbb..',
  '..ssssssbbbbb...',
]
const LEGS = [['...l..l..l..l...', '..l..l..l..l....'], ['...l..l..l..l...', '....l..l..l..l..']]
const pixels = (rows: string[], dy = 0) => rows.flatMap((r, y) => [...r].flatMap((ch, x) => COLOR[ch] ? [<rect key={`${x},${y + dy}`} x={x} y={y + dy} width={1.02} height={1.02} fill={COLOR[ch]} />] : []))

export function Crab() {
  return <span className="crab" aria-hidden="true"><svg viewBox="0 0 16 10"><g className="crab-body">{pixels(BODY)}</g><g className="crab-legs a">{pixels(LEGS[0], 8)}</g><g className="crab-legs b">{pixels(LEGS[1], 8)}</g></svg></span>
}
