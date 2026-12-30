import { useEffect, useRef } from 'react'

import { cx } from '../lib/cx'

const BAR = 2
const GAP = 2

/** Loudness over time: a new bar enters on the right and the rest move left. */
export function Waveform({ level, className }: { level: () => number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const read = useRef(level)
  read.current = level
  useEffect(() => {
    const canvas = ref.current
    const paint = canvas?.getContext('2d')
    if (!canvas || !paint) return
    const bars: number[] = []
    let peak = 0
    let last = 0
    let frame = 0
    const draw = (time: number) => {
      frame = requestAnimationFrame(draw)
      peak = Math.max(peak, read.current())
      if (time - last < 55) return
      last = time
      const scale = window.devicePixelRatio || 1
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
        canvas.width = Math.round(width * scale)
        canvas.height = Math.round(height * scale)
      }
      const room = Math.ceil(width / (BAR + GAP))
      // Speech is quiet on a linear scale; the root makes it readable.
      bars.push(Math.min(1, Math.sqrt(peak * 4)))
      peak = 0
      if (bars.length > room) bars.splice(0, bars.length - room)
      paint.setTransform(scale, 0, 0, scale, 0, 0)
      paint.clearRect(0, 0, width, height)
      paint.fillStyle = getComputedStyle(canvas).color
      for (let i = 0; i < room; i++) {
        const value = bars[bars.length - 1 - i]
        const tall = Math.max(BAR, (value ?? 0) * height)
        paint.globalAlpha = value === undefined || value < 0.08 ? 0.35 : 1
        paint.beginPath()
        paint.roundRect(width - (i + 1) * (BAR + GAP) + GAP, (height - tall) / 2, BAR, tall, 1)
        paint.fill()
      }
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [])
  return <canvas ref={ref} aria-hidden className={cx('block min-w-0', className)} />
}
