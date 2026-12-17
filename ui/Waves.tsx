import { useEffect, useRef } from 'react'
import { sea } from './sea.ts'

/** A program can stay silent for hours. The sea does not have to move all that time. */
const ENOUGH = 90_000

/** What there is to see until a program says something. */
export function Waves() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => sea(canvas.current!, ENOUGH), [])
  return <canvas ref={canvas} className="waves" aria-hidden />
}
