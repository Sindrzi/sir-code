// The words and the lines for the speed of a reply (components/ReplySpeed.tsx).

import type { ReplySpeed } from '../../shared/types'

/** "9.4", "42", "1,204". */
export const rateLabel = (rate: number): string => (Math.round(rate * 10) < 100 ? String(Math.round(rate * 10) / 10) : Math.round(rate).toLocaleString('en-US'))

/**
 * The highest and the lowest are estimates, so they are whole numbers. Next to
 * an average with a decimal they round away from it, or 9 would be the highest of 9.4.
 */
export function wholeLabels({ average, highest, lowest }: Pick<ReplySpeed, 'average' | 'highest' | 'lowest'>): { highest: string | null; lowest: string | null } {
  const decimal = average !== null && average * 10 < 99.5
  const label = (rate: number | null, away: (rate: number) => number) => (rate === null ? null : (decimal ? away(rate) : Math.round(rate)).toLocaleString('en-US'))
  return { highest: label(highest, Math.ceil), lowest: label(lowest, Math.floor) }
}

/** "0.8 s", "14 s", "1 min 5 s", "1 h 2 min". */
export function timeLabel(ms: number): string {
  if (ms > 0 && ms < 50) return '<0.1 s'
  const tenths = Math.round(ms / 100)
  if (tenths < 100) return `${tenths / 10} s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
}

/** What the button says: the speed, or else what is known. */
export function speedLabel(speed: ReplySpeed): string {
  if (speed.average !== null) return `${speed.estimated ? 'about ' : ''}${rateLabel(speed.average)} tok/s`
  return speed.firstTokenMs !== null ? `first token after ${timeLabel(speed.firstTokenMs)}` : `took ${timeLabel(speed.totalMs)}`
}

/** One line for each request, and what happened between two of them, short enough for the strip there. */
export function speedLines({ points, pauses }: ReplySpeed): { lines: { at: number; value: number }[][]; gaps: string[] } {
  const parts: ReplySpeed['points'][] = []
  for (const point of points) {
    if (parts.at(-1)?.[0]!.round === point.round) parts.at(-1)!.push(point)
    else parts.push([point])
  }
  return {
    lines: parts.map((part) => part.map(({ ms, rate }) => ({ at: ms, value: rate }))),
    gaps: parts.slice(1).map((part, n) => {
      const [from, to] = [parts[n]!.at(-1)!.ms, part[0]!.ms]
      const between = pauses.filter((pause) => pause.from >= from && pause.to <= to)
      const tools = [...new Set(between.flatMap((pause) => pause.tools))]
      if (!tools.length) return ''
      const [first] = tools
      return `${first!.length > 15 ? `${first!.slice(0, 14)}…` : first}${tools.length > 1 ? ` +${tools.length - 1}` : ''}, ${timeLabel(between.reduce((sum, pause) => sum + pause.to - pause.from, 0))}`
    }),
  }
}
