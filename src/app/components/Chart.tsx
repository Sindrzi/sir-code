// Charts the assistant can draw: a fenced block with the language `chart` and a
// small JSON body. Drawn as SVG here rather than with a charting library, so a
// chart inherits the app's colours and fonts and adds nothing to the bundle.

import { useState, type PointerEvent } from 'react'

export type ChartSpec = {
  type: 'bar' | 'line'
  title?: string
  unit?: string
  data: { label: string; value: number }[]
}

type Input = {
  type?: unknown
  title?: unknown
  unit?: unknown
  data?: unknown
}

/**
 * A chart spec from the model's text, or null when it is not one. Labels accept
 * `label`/`name`/`x`/`category`, values `value`/`y`/`count`, and `[label, value]`
 * pairs, because models write all of those.
 */
export function parseChart(source: string): ChartSpec | null {
  let raw: Input
  try {
    raw = JSON.parse(source) as Input
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.data)) return null
  const data: { label: string; value: number }[] = []
  for (const row of raw.data) {
    if (Array.isArray(row) && row.length >= 2) {
      const value = Number(row[1])
      if (Number.isFinite(value)) data.push({ label: String(row[0]), value })
      continue
    }
    if (row && typeof row === 'object') {
      const entry = row as Record<string, unknown>
      const label = entry.label ?? entry.name ?? entry.x ?? entry.category
      const value = Number(entry.value ?? entry.y ?? entry.count)
      if (label !== undefined && Number.isFinite(value)) data.push({ label: String(label), value })
    }
  }
  if (data.length < 2) return null
  return {
    type: raw.type === 'line' || raw.type === 'area' ? 'line' : 'bar',
    ...(typeof raw.title === 'string' && raw.title.trim() ? { title: raw.title.trim() } : {}),
    ...(typeof raw.unit === 'string' && raw.unit.trim() ? { unit: raw.unit.trim() } : {}),
    data: data.slice(0, 24),
  }
}

const WIDTH = 640
const HEIGHT = 260
const PAD = { top: 14, right: 18, bottom: 38, left: 46 }

function short(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`
  if (abs >= 1_000) return `${Number((value / 1_000).toFixed(1))}k`
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)))
}

/** Round tick values covering the data, at most five of them. */
function ticks(min: number, max: number): number[] {
  const span = max - min || 1
  const rough = span / 4
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((candidate) => candidate >= rough) ?? magnitude * 10
  const start = Math.floor(min / step) * step
  const end = Math.ceil(max / step) * step
  const values: number[] = []
  for (let value = start; value <= end + step / 2; value += step) values.push(Number(value.toFixed(6)))
  return values
}

/** The lines across, with their values at the left. */
const Grid = ({ marks, y, left, right }: { marks: number[]; y: (value: number) => number; left: number; right: number }) =>
  marks.map((mark) => (
    <g key={mark}>
      <line x1={left} x2={right} y1={y(mark)} y2={y(mark)} stroke="var(--color-line)" strokeWidth={1} />
      <text x={left - 8} y={y(mark) + 4} textAnchor="end" fontSize={11} fill="var(--color-faint)">
        {short(mark)}
      </text>
    </g>
  ))

export function Chart({ spec }: { spec: ChartSpec }) {
  const values = spec.data.map((point) => point.value)
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const marks = ticks(low, high === 0 && low === 0 ? 1 : high)
  const floor = Math.min(low, marks[0])
  const ceiling = Math.max(high, marks[marks.length - 1])
  const plotWidth = WIDTH - PAD.left - PAD.right
  const plotHeight = HEIGHT - PAD.top - PAD.bottom
  const y = (value: number) => PAD.top + plotHeight - ((value - floor) / (ceiling - floor || 1)) * plotHeight
  const step = plotWidth / spec.data.length
  const baseline = y(0)
  const everyLabel = spec.data.length > 12 ? Math.ceil(spec.data.length / 10) : 1
  const barWidth = Math.max(6, Math.min(48, step * 0.56))
  const points = spec.data.map((point, index) => ({ x: PAD.left + index * step + step / 2, y: y(point.value) }))

  return (
    <figure className="my-4 overflow-hidden rounded-card border border-line bg-surface">
      <div className="flex items-baseline justify-between gap-3 px-4 pt-3.5">
        <figcaption className="text-[13.5px] font-medium">{spec.title ?? 'Chart'}</figcaption>
        {spec.unit && <span className="text-[11.5px] text-faint">{spec.unit}</span>}
      </div>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width="100%" className="block" role="img" aria-label={spec.title ?? 'Chart'}>
        <Grid marks={marks} y={y} left={PAD.left} right={WIDTH - PAD.right} />
        {low < 0 && <line x1={PAD.left} x2={WIDTH - PAD.right} y1={baseline} y2={baseline} stroke="var(--color-line-strong)" strokeWidth={1} />}

        {spec.type === 'bar'
          ? spec.data.map((point, index) => {
              const top = Math.min(y(point.value), baseline)
              const height = Math.max(Math.abs(baseline - y(point.value)), 1)
              return (
                <g key={`${point.label}-${index}`}>
                  <rect
                    x={PAD.left + index * step + (step - barWidth) / 2}
                    y={top}
                    width={barWidth}
                    height={height}
                    rx={3}
                    fill="var(--color-accent)"
                    fillOpacity={0.85}
                  />
                  {spec.data.length <= 12 && (
                    <text x={PAD.left + index * step + step / 2} y={top - 6} textAnchor="middle" fontSize={10.5} fill="var(--color-muted)">
                      {short(point.value)}
                    </text>
                  )}
                </g>
              )
            })
          : (
              <>
                <polyline
                  points={points.map((point) => `${point.x},${point.y}`).join(' ')}
                  fill="none"
                  stroke="var(--color-accent)"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {points.map((point, index) => (
                  <circle key={`dot-${index}`} cx={point.x} cy={point.y} r={3} fill="var(--color-surface)" stroke="var(--color-accent)" strokeWidth={2} />
                ))}
              </>
            )}

        {spec.data.map((point, index) =>
          index % everyLabel === 0 ? (
            <text key={`label-${index}`} x={PAD.left + index * step + step / 2} y={HEIGHT - 14} textAnchor="middle" fontSize={11} fill="var(--color-faint)">
              {point.label.length > 12 ? `${point.label.slice(0, 11)}…` : point.label}
            </text>
          ) : null,
        )}
      </svg>
    </figure>
  )
}

export type TimePoint = { at: number; value: number }

/** Half of the second a point stands for. */
const HALF = 500
const TICK_ROOM = 32

/** Seconds where the last moment is within a minute, else minutes and seconds. */
const clock = (ms: number, last: number) =>
  last < 60_000 ? String(last < 10_000 ? Math.round(ms / 100) / 10 : Math.round(ms / 1000)) : `${Math.floor(Math.round(ms / 1000) / 60)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}`

/**
 * Where moments go between `left` and `right`: the lines share the room by how
 * long they are, and each pause between two of them has the same small strip,
 * or one long pause would leave no room for the lines.
 */
export function timeAxis(lines: TimePoint[][], left: number, right: number) {
  const spans = lines.map((line) => ({ from: line[0]!.at - HALF, to: line.at(-1)!.at + HALF }))
  const pauses = lines.length - 1
  const strip = pauses ? Math.min(20, ((right - left) / 2) / pauses) : 0
  const total = spans.reduce((sum, span) => sum + span.to - span.from, 0)
  const scale = (right - left - strip * pauses) / total
  let edge = left
  const starts = spans.map((span) => {
    const start = edge
    edge += (span.to - span.from) * scale + strip
    return start
  })
  const x = (line: number, at: number) => starts[line]! + (at - spans[line]!.from) * scale
  const step = ([1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1_200, 3_600].find((seconds) => seconds * 1_000 * scale >= TICK_ROOM * 1.5) ?? 7_200) * 1_000
  const [first, last] = [spans[0]!, spans.at(-1)!]
  const ends = [
    { x: left, label: clock(first.from, last.to) },
    { x: right, label: clock(last.to, last.to) },
  ]
  const ticks = [ends[0]!]
  spans.forEach((span, line) => {
    for (let at = Math.ceil(span.from / step) * step; at <= span.to; at += step) {
      const place = x(line, at)
      if (place - ticks.at(-1)!.x > TICK_ROOM && right - place > TICK_ROOM) ticks.push({ x: place, label: clock(at, last.to) })
    }
  })
  ticks.push(ends[1]!)
  return { x, ticks, gaps: starts.slice(1).map((start) => ({ x: start - strip, width: strip })) }
}

const TIME = { width: 360, height: 176, top: 16, right: 14, bottom: 34, left: 36 }

/**
 * A value over time, in stretches with named pauses between them. Nothing in it
 * is told by colour alone: the line, the dashed average and the pauses differ
 * in form, and the highest and lowest carry their numbers.
 */
export function TimeChart({ title, lines, gaps, average, extremes, read }: { title: string; lines: TimePoint[][]; gaps: string[]; average: number | null; /** The highest and the lowest in words. */ extremes: [string, string]; read: (at: number, value: number) => string }) {
  const [shown, setShown] = useState<number | null>(null)
  const right = TIME.width - TIME.right
  const floor = TIME.height - TIME.bottom
  const axis = timeAxis(lines, TIME.left, right)
  const points = lines.flatMap((line, index) => line.map((point) => ({ ...point, x: axis.x(index, point.at) })))
  const [low, high] = [points.reduce((a, b) => (b.value < a.value ? b : a)), points.reduce((a, b) => (b.value > a.value ? b : a))]
  const marks = ticks(0, Math.max(high.value, average ?? 0) || 1)
  const y = (value: number) => floor - (value / marks.at(-1)!) * (floor - TIME.top)
  const look = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const at = ((event.clientX - box.left) / box.width) * TIME.width
    setShown(points.reduce((best, point, index) => (Math.abs(point.x - at) < Math.abs(points[best]!.x - at) ? index : best), 0))
  }
  const current = shown === null ? undefined : points[shown]

  return (
    <figure className="mt-3">
      <figcaption className="flex justify-between gap-3 text-[11.5px] text-muted">
        <span>{title}</span>
        <span className="tabular-nums text-fg">{current && read(current.at, current.value)}</span>
      </figcaption>
      <svg viewBox={`0 0 ${TIME.width} ${TIME.height}`} width="100%" className="mt-1 block touch-pan-y" role="img" aria-label={`${title}, from ${read(points[0]!.at, points[0]!.value)} to ${read(points.at(-1)!.at, points.at(-1)!.value)}`} onPointerMove={look} onPointerDown={look} onPointerLeave={() => setShown(null)}>
        <Grid marks={marks} y={y} left={TIME.left} right={right} />
        {average !== null && (
          <line x1={TIME.left} x2={right} y1={y(average)} y2={y(average)} stroke="var(--color-muted)" strokeWidth={1} strokeDasharray="4 3">
            <title>Average</title>
          </line>
        )}
        {axis.gaps.map((gap, index) => (
          <g key={index}>
            <title>{gaps[index] || 'Pause'}</title>
            <rect x={gap.x + 1} y={TIME.top} width={Math.max(1, gap.width - 2)} height={floor - TIME.top} fill="var(--color-surface-2)" />
            {gap.width >= 14 && gaps[index] && (
              <text transform={`translate(${gap.x + gap.width / 2 + 3.5} ${floor - 5}) rotate(-90)`} fontSize={10} fill="var(--color-muted)">
                {gaps[index]}
              </text>
            )}
          </g>
        ))}
        {lines.map((line, index) =>
          line.length === 1 ? (
            <circle key={index} cx={axis.x(index, line[0]!.at)} cy={y(line[0]!.value)} r={2.5} fill="var(--color-accent)" />
          ) : (
            <polyline key={index} points={line.map((point) => `${axis.x(index, point.at)},${y(point.value)}`).join(' ')} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ),
        )}
        {high.value > low.value &&
          [high, low].map((point) => (
            <g key={point === high ? 'high' : 'low'}>
              <circle cx={point.x} cy={y(point.value)} r={4} fill="var(--color-accent)" stroke="var(--color-surface)" strokeWidth={2} />
              <text
                x={Math.min(right - 10, Math.max(TIME.left + 10, point.x + (point === low && y(low.value) + 15 > floor ? 16 : 0)))}
                y={point === high ? y(point.value) - 7 : y(point.value) + 15 > floor ? floor - 3 : y(point.value) + 15}
                textAnchor="middle"
                fontSize={11}
                fontWeight={600}
                fill="var(--color-fg)"
                stroke="var(--color-surface)"
                strokeWidth={3}
                paintOrder="stroke"
              >
                {extremes[point === high ? 0 : 1]}
              </text>
            </g>
          ))}
        {current && (
          <>
            <line x1={current.x} x2={current.x} y1={TIME.top} y2={floor} stroke="var(--color-line-strong)" strokeWidth={1} />
            <circle cx={current.x} cy={y(current.value)} r={4} fill="var(--color-surface)" stroke="var(--color-accent)" strokeWidth={2} />
          </>
        )}
        {axis.ticks.map((tick) => (
          <text key={tick.x} x={tick.x} y={floor + 14} textAnchor="middle" fontSize={11} fill="var(--color-faint)" className="tabular-nums">
            {tick.label}
          </text>
        ))}
        <text x={(TIME.left + right) / 2} y={TIME.height - 4} textAnchor="middle" fontSize={11} fill="var(--color-faint)">
          {points.at(-1)!.at + HALF < 60_000 ? 'Seconds' : 'Minutes'} since the start{average === null ? '' : ' · dashed: average'}
        </text>
      </svg>
    </figure>
  )
}
