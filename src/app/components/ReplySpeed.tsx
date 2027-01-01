import { useEffect, useId, useRef, useState } from 'react'

import type { ReplySpeed as Speed, TokenUsage } from '../../shared/types'
import { useModels } from '../lib/api'
import { costLabel } from '../lib/format'
import { rateLabel, speedLabel, speedLines, timeLabel, wholeLabels } from '../lib/replySpeed'
import { TimeChart } from './Chart'
import { Popover } from './ui'

type Props = { speed: Speed; usage?: TokenUsage; model?: string | null }

/** The most room the panel takes, the least it is of use in, and what stays free around it. */
const HEIGHT = 640
const LEAST = 240
const GAP = 6
const EDGE = 8

type Place = { up: boolean; height: number; shift: number; within: HTMLElement | null }

/**
 * Where the panel goes in the part of the page that scrolls, which ends where
 * the header and what stands over the composer begin. Where neither side of
 * the button has room, it goes over the button.
 */
function placeAt(button: HTMLElement, scroller: HTMLElement | null): Place {
  const line = button.getBoundingClientRect()
  const { top, bottom } = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
  const [above, below] = [line.top - top - GAP - EDGE, bottom - line.bottom - GAP - EDGE]
  const up = above >= HEIGHT || above > below
  const room = Math.max(0, up ? above : below)
  const height = Math.min(HEIGHT, Math.max(room, Math.min(LEAST, bottom - top - 2 * EDGE)))
  return { up, height, shift: height > room ? height - room : 0, within: button.closest<HTMLElement>('[aria-modal]') }
}

function scrollerOf(node: HTMLElement): HTMLElement | null {
  let at = node.parentElement
  while (at && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement
  return at
}

/**
 * How fast a reply was written: the average, and on a click everything that
 * was measured. Not positioned, so the panel hangs from the line it stands in.
 */
export function ReplySpeed({ speed, usage, model }: Props) {
  const [place, setPlace] = useState<Place | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const open = place !== null

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setPlace(null)
    }
    // Taken before anyone else: a helper's session behind it stays open.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setPlace(null)
      button.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  // The scrolling part gets smaller when an approval comes up under it.
  useEffect(() => {
    const scroller = open && scrollerOf(button.current!)
    if (!scroller) return
    const observer = new ResizeObserver(() => setPlace((now) => now && placeAt(button.current!, scroller)))
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [open])

  const toggle = () => setPlace(open ? null : placeAt(button.current!, scrollerOf(button.current!)))
  const label = speedLabel(speed)

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title="Show how fast this reply was written"
        onClick={toggle}
        className="rounded-[4px] underline-offset-2 transition-colors hover:text-fg hover:underline max-md:-mx-2 max-md:-my-3 max-md:px-2 max-md:py-3"
      >
        {label}
      </button>
      <Popover
        open={open}
        onClose={() => setPlace(null)}
        within={place?.within}
        from={place?.up === false ? 'top' : 'bottom'}
        panelRef={panel}
        id={panelId}
        role="dialog"
        aria-label="Speed of this reply"
        style={{ maxHeight: place?.height, [place?.up === false ? 'marginTop' : 'marginBottom']: GAP - (place?.shift ?? 0) }}
        className={`scrollbar-thin absolute left-0 z-40 w-[380px] max-w-full overflow-y-auto overscroll-contain rounded-[14px] bg-surface p-3.5 text-[12.5px] text-fg shadow-pop ${place?.up === false ? 'top-full' : 'bottom-full'}`}
      >
        <SpeedDetails speed={speed} usage={usage} model={model} />
      </Popover>
    </>
  )
}

/** What the panel holds. */
export function SpeedDetails({ speed, usage, model }: Props) {
  const { data: models } = useModels()
  const { lines, gaps } = speedLines(speed)
  const { average, highest, hidden, requests, measured, unreported = 0 } = speed
  const whole = wholeLabels(speed)
  const time = (ms: number | null) => (ms === null ? '–' : timeLabel(ms))
  const count = (tokens: number) => tokens.toLocaleString('en-US')
  const times: [string, string][] = [
    ['First token', time(speed.firstTokenMs)],
    ...(requests > 1 ? [['First token per request, average', time(speed.firstTokenAverageMs)] as [string, string]] : []),
    ['Writing', time(speed.writingMs)],
    ['Waiting', time(speed.waitingMs)],
    ['Tools', time(speed.toolsMs)],
    ['Total', time(speed.totalMs)],
  ]
  const spent: [string, string][] = [
    ...(usage
      ? ([
          ['Input', count(usage.prompt)],
          ['Cached', count(usage.cached ?? 0)],
          ['Output', count(usage.completion)],
        ] as [string, string][])
      : unreported
        ? [['Tokens', 'not known'] as [string, string]]
        : []),
    ['Requests', count(requests)],
    ...(speed.fast ? [['Answered in Fast', `${speed.fast.served} of ${speed.fast.asked}`] as [string, string]] : []),
    ...(speed.fast?.extra ? [['Fast cost more by', costLabel(speed.fast.extra)] as [string, string]] : []),
  ]
  const notes = [
    average === null && !speed.overcounted && 'There is no speed: the reply did not come piece by piece, was too short, or its tokens were not reported.',
    speed.overcounted === true && `The model counted more tokens than it sent, and did not say which${average === null ? ', so there is no speed' : '. Those requests are not in the speed'}.`,
    average !== null && highest === null && 'Too short or too uneven for a highest, a lowest and a graph.',
    highest !== null && 'Highest, lowest and the graph are estimated from the length of the text.',
    hidden > 0 && `The model counted ${count(hidden)} thinking tokens that it did not send. They are left out${average === null ? '' : ', so the speed is about right, not exact'}.`,
    average !== null && measured < requests && `The speed is of ${measured} of ${requests} requests. The others did not come piece by piece, were too short, or their tokens were not reported.`,
    Boolean(usage) && unreported > 0 && `The tokens are those of ${requests - unreported} of ${requests} requests. The API did not say what the ${unreported === 1 ? 'other' : 'others'} used.`,
    speed.fast !== undefined && speed.fast.served < speed.fast.asked && 'The other requests were answered at the usual speed, for the usual price.',
    speed.toolsMs > 0 && 'Tools include the time they waited for your answer.',
  ].filter((note) => note !== false)

  return (
    <div className="max-md:text-[14px]">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-medium">Speed</h2>
        {model && <span className="min-w-0 truncate text-muted">{models?.items.find((item) => item.id === model)?.name ?? model}</span>}
      </div>
      <dl className="mt-2.5 grid grid-cols-3 gap-2">
        {(
          [
            ['Average', average === null ? null : rateLabel(average)],
            ['Highest', whole.highest],
            ['Lowest', whole.lowest],
          ] as const
        ).map(([name, rate]) => (
          <div key={name} className="min-w-0">
            <dt className="text-[11.5px] text-muted">{name}</dt>
            <dd className="text-[19px] font-semibold leading-7 tabular-nums">
              {rate === null ? '–' : `${speed.estimated ? '~' : ''}${rate}`}
              {rate !== null && <span className="text-[11.5px] font-normal text-muted"> tok/s</span>}
            </dd>
          </div>
        ))}
      </dl>
      {lines.length > 0 && <TimeChart title="Tokens per second" lines={lines} gaps={gaps} average={average} extremes={[whole.highest ?? '', whole.lowest ?? '']} read={(at, value) => `${timeLabel(at)}: ${wholeRate(value)} tok/s`} />}
      <Rows rows={times} />
      <Rows rows={spent} />
      {notes.map((note) => (
        <p key={note} className="mt-2 text-[11.5px] leading-snug text-muted max-md:text-[12.5px]">
          {note}
        </p>
      ))}
      {lines.length > 0 && <Numbers speed={speed} />}
    </div>
  )
}

const Rows = ({ rows }: { rows: [string, string][] }) => (
  <dl className="mt-2.5 border-t border-line/70 pt-2">
    {rows.map(([name, value]) => (
      <div key={name} className="flex justify-between gap-3 py-[2px]">
        <dt className="text-muted">{name}</dt>
        <dd className="tabular-nums">{value}</dd>
      </div>
    ))}
  </dl>
)

const wholeRate = (rate: number) => Math.round(rate).toLocaleString('en-US')

/** The graph as a table, for whoever cannot or does not want to read the line. */
function Numbers({ speed: { points, pauses } }: { speed: Speed }) {
  const rows = [...points.map((point) => ({ at: point.ms, tools: null, value: wholeRate(point.rate) })), ...pauses.map((pause) => ({ at: pause.from, tools: pause.tools.join(', '), value: timeLabel(pause.to - pause.from) }))].sort((a, b) => a.at - b.at)
  return (
    <details className="mt-2.5 border-t border-line/70 pt-2">
      <summary className="cursor-pointer text-muted hover:text-fg max-md:py-2.5">The graph as numbers</summary>
      <table className="mt-1.5 w-full tabular-nums">
        <thead>
          <tr className="text-left text-[11.5px] text-muted [&_th]:font-normal">
            <th scope="col">After</th>
            <th scope="col" className="text-right">
              Tokens per second
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              <td className="[overflow-wrap:anywhere]">{row.tools === null ? timeLabel(row.at) : <span className="text-muted">{row.tools}</span>}</td>
              <td className={row.tools === null ? 'text-right' : 'whitespace-nowrap text-right text-muted'}>{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}
