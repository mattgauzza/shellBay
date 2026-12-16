import { useEffect, useRef } from 'react'

/** One wave takes this long from the open sea to the beach. */
const CROSSING = 13_000, WAVES = 7, FRAME = 1000 / 30
/** The part of the way that is in front of the bay. */
const OUTSIDE = 0.36
/** How far the waves turn at the sides of the bay's mouth. */
const FAN = 1.22
/** A program can stay silent for hours. The sea does not have to move all that time. */
const ENOUGH = 90_000
type Point = [number, number]
const smooth = (n: number) => { const x = Math.min(1, Math.max(0, n)); return x * x * (3 - 2 * x) }
/** Cuts the corners of an open line until it is round. */
const round = (l: Point[], times = 4): Point[] => times ? round([l[0], ...l.slice(1).flatMap((b, i): Point[] => { const a = l[i]; return [[a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]] }), l[l.length - 1]], times - 1) : l

/** A bay with a narrow mouth. "s" goes from its left side (-1) to its right (1). */
function bay(w: number, h: number) {
  const mouth = h * 0.27, size = Math.min(h * 0.44, w * 0.3), half = size * 0.42
  const reach = (s: number) => size * (1 + 0.07 * Math.sin(s * 3.3 + 0.6) - 0.1 * s * s)
  /** Where a wave is that has gone "r" of the way from the mouth to the beach. */
  const inside = (s: number, r: number): Point => [w / 2 + half * s + Math.sin(s * FAN) * reach(s) * r, mouth + Math.cos(s * FAN) * reach(s) * r]
  const shore: Point[] = round([
    [-40, mouth - h * 0.1], [w / 2 - half - size * 1.3, mouth - h * 0.035], [w / 2 - half - size * 0.5, mouth - h * 0.075], [w / 2 - half, mouth - h * 0.03], [w / 2 - half - size * 0.04, mouth + h * 0.035],
    ...Array.from({ length: 13 }, (_, i) => inside(i / 6 - 1, 1)),
    [w / 2 + half + size * 0.02, mouth + h * 0.05], [w / 2 + half + size * 0.06, mouth - h * 0.02], [w / 2 + half + size * 0.6, mouth - h * 0.05], [w / 2 + half + size * 1.4, mouth - h * 0.12], [w + 40, mouth - h * 0.09]
  ])
  return { mouth, inside, shore }
}

/** A quiet bay. Waves come in from the open sea, fan out behind its mouth and run out on the beach. */
export function Waves() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = canvas.current!, g = c.getContext('2d')!, css = getComputedStyle(c), color = (n: string) => css.getPropertyValue(n).trim()
    const land = color('--side'), hill = color('--line'), foam = color('--text'), still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const ground = document.createElement('canvas'), began = performance.now()
    let w = 0, h = 0, frame = 0, drawn = 0, place = bay(1, 1)
    const line = (g: CanvasRenderingContext2D, l: Point[]) => { g.beginPath(); for (const [x, y] of l) g.lineTo(x, y) }
    /** The land does not change, so it is drawn once. */
    const build = () => {
      const g = ground.getContext('2d')!
      g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
      g.lineJoin = 'round'
      line(g, [...place.shore, [w + 40, h + 40], [-40, h + 40]])
      g.closePath()
      g.fillStyle = land
      g.fill()
      g.clip()
      // a wide line in one color and a narrower one over it leave two lines at that distance from the shore
      for (const d of [0.15, 0.095, 0.052, 0.022]) for (const [color, width] of [[hill, 1.2], [land, -1.2]] as const) { line(g, place.shore); g.strokeStyle = color; g.lineWidth = h * d * 2 + width; g.stroke() }
    }
    const draw = (t: number) => {
      const { mouth, inside, shore } = place
      g.clearRect(0, 0, w, h)
      g.strokeStyle = foam
      for (let k = 0; k < WAVES; k++) {
        const p = (k / WAVES + t / CROSSING) % 1, sway = t / 2400 + k * 2.1
        if (p < OUTSIDE) {
          const y = -h * 0.04 + (mouth + h * 0.04) * (p / OUTSIDE)
          line(g, Array.from({ length: Math.ceil(w / 12) + 1 }, (_, i): Point => [i * 12, y + h * 0.007 * Math.sin(i / 8 + sway) + h * 0.004 * Math.sin(i / 3.1 - sway)]))
        } else {
          // it slows down where the water gets shallow
          const r = 1 - (1 - (p - OUTSIDE) / (1 - OUTSIDE)) ** 1.35
          line(g, Array.from({ length: 61 }, (_, i) => { const s = i / 30 - 1; return inside(s, r * (1 + 0.025 * (1 - r) * Math.sin(s * 6 + sway))) }))
        }
        // and thins out on the sand
        g.globalAlpha = smooth(p / 0.2) * smooth((1 - p) / 0.14) * (0.14 + 0.5 * p)
        g.lineWidth = 1 + 1.3 * p
        g.stroke()
      }
      g.globalAlpha = 1
      g.drawImage(ground, 0, 0, w, h)
      // the wet edge of the sand breathes as each one arrives
      g.globalAlpha = 0.34 + 0.16 * Math.cos((t / CROSSING) * WAVES * 2 * Math.PI)
      g.lineWidth = 1.6
      line(g, shore)
      g.stroke()
      g.globalAlpha = 1
    }
    const now = () => (still ? 0 : performance.now() - began)
    const move = () => {
      const t = now()
      if (t - drawn >= FRAME) { drawn = t; draw(t) }
      if (t < ENOUGH) frame = requestAnimationFrame(move)
    }
    const fit = new ResizeObserver(() => {
      w = c.clientWidth; h = c.clientHeight
      if (!w || !h) return
      for (const x of [c, ground]) { x.width = w * devicePixelRatio; x.height = h * devicePixelRatio }
      g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
      place = bay(w, h)
      build()
      draw(Math.min(now(), ENOUGH))
    })
    fit.observe(c)
    if (!still) frame = requestAnimationFrame(move)
    return () => { cancelAnimationFrame(frame); fit.disconnect() }
  }, [])
  return <canvas ref={canvas} className="waves" aria-hidden />
}
