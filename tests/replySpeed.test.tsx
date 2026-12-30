import { expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'

import { timeAxis } from '../src/app/components/Chart'
import { AssistantMessage } from '../src/app/components/Message'
import { SpeedDetails } from '../src/app/components/ReplySpeed'
import { rateLabel, speedLabel, speedLines, timeLabel, wholeLabels } from '../src/app/lib/replySpeed'
import type { ReplySpeed, TokenUsage } from '../src/shared/types'

const speed: ReplySpeed = {
  average: 41.6, highest: 58.2, lowest: 30, firstTokenMs: 1_240, firstTokenAverageMs: 900, writingMs: 5_000, waitingMs: 1_800, toolsMs: 7_000, totalMs: 14_200,
  estimated: false, hidden: 0, requests: 2, measured: 2,
  points: [{ ms: 1_740, rate: 30, round: 0 }, { ms: 2_740, rate: 40, round: 0 }, { ms: 11_000, rate: 58.2, round: 1 }, { ms: 12_000, rate: 41, round: 1 }],
  pauses: [{ from: 3_300, to: 10_300, tools: ['run_command', 'read_file'] }],
}
const usage: TokenUsage = { prompt: 1_200, completion: 208, cached: 800 }
const text = (html: string) => html.replace(/<title>.*?<\/title>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
const footer = (more: object) => text(renderToStaticMarkup(<AssistantMessage content="Hi" usage={usage} cost={0.02} {...more} />))
const details = (more: Partial<ReplySpeed> = {}, spent: TokenUsage | null = usage) =>
  text(renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><SpeedDetails speed={{ ...speed, ...more }} usage={spent ?? undefined} model="glm-5.4" /></QueryClientProvider>))

test('the speed stands after tokens and cost, as a button that opens the details', () => {
  expect(footer({ speed })).toContain('1.4k tokens · $0.02 · 42 tok/s')
  const html = renderToStaticMarkup(<AssistantMessage content="Hi" usage={usage} speed={speed} />)
  expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>42 tok\/s<\/button>/)
})

test('an older reply, and one that is being written, show nothing', () => {
  expect(footer({})).not.toContain('tok/s')
  expect(footer({ speed, streaming: true })).not.toContain('tok/s')
})

test('the button says about where thinking was left out, and what is known where there is no speed', () => {
  expect(speedLabel({ ...speed, estimated: true })).toBe('about 42 tok/s')
  expect(speedLabel({ ...speed, average: null })).toBe('first token after 1.2 s')
  expect(speedLabel({ ...speed, average: null, firstTokenMs: null })).toBe('took 14 s')
  expect(footer({ usage: undefined, cost: undefined, speed: { ...speed, average: null } })).toContain('first token after 1.2 s')
})

test('numbers are short', () => {
  expect([0.4, 9.94, 9.96, 41.6, 1_204].map(rateLabel)).toEqual(['0.4', '9.9', '10', '42', '1,204'])
  expect([0, 30, 1_240, 9_960, 14_200, 59_700, 65_000, 3_725_000].map(timeLabel)).toEqual(['0 s', '<0.1 s', '1.2 s', '10 s', '14 s', '1 min', '1 min 5 s', '1 h 2 min'])
})

test('the details name every number, and the graph is there as text', () => {
  const shown = details()
  for (const part of ['Average 42', 'Highest 58', 'Lowest 30', 'First token 1.2 s', 'First token per request, average 0.9 s', 'Writing 5 s', 'Waiting 1.8 s', 'Tools 7 s', 'Total 14 s', 'Input 1,200', 'Cached 800', 'Output 208', 'Requests 2'])
    expect(shown).toContain(part)
  expect(shown).toContain('run_command, read_file 7 s')
  expect(shown).toMatch(/1\.7 s 30 .*2\.7 s 40 .*11 s 58 .*12 s 41/)
})

test('what is missing is said instead of made up', () => {
  const unknown = details({ average: null, highest: null, lowest: null, firstTokenMs: null, firstTokenAverageMs: null, points: [], pauses: [], measured: 0, requests: 1 })
  expect(unknown).toContain('Average – Highest – Lowest –')
  expect(unknown).toContain('no speed')
  expect(details({ estimated: true, hidden: 5_000 })).toContain('5,000 thinking tokens')
  expect(details({ requests: 3 })).toContain('2 of 3 requests')
  expect(details({ requests: 3, unreported: 1 })).toContain('The tokens are those of 2 of 3 requests. The API did not say what the other used.')
  expect(details({ requests: 1, unreported: 1 }, null)).toContain('Tokens not known')
  expect(details({ highest: null, lowest: null, points: [] })).toContain('Too short')
  expect(details({}, null)).not.toContain('Input')
})

test('each request is a line of its own and the pause between them has its tools', () => {
  const { lines, gaps } = speedLines(speed)
  expect(lines.map((line) => line.length)).toEqual([2, 2])
  expect(gaps).toEqual(['run_command +1, 7 s'])
  // The requests between two lines can be too short to be drawn: their tools still are named.
  const skipped = speedLines({ ...speed, pauses: [{ from: 3_300, to: 5_000, tools: ['a'] }, { from: 5_500, to: 6_000, tools: ['a'] }, { from: 6_100, to: 10_300, tools: ['b'] }] })
  expect(skipped.gaps).toEqual(['a +1, 6.4 s'])
  expect(speedLines({ ...speed, pauses: [{ from: 3_300, to: 10_300, tools: ['mcp__server__search_everything'] }] }).gaps).toEqual(['mcp__server__s…, 7 s'])
  expect(speedLines({ ...speed, pauses: [] }).gaps).toEqual([''])
})

test('time runs across in order, a long pause takes little of it, and labels keep apart', () => {
  const lines = [[{ at: 1_500, value: 1 }, { at: 9_500, value: 1 }], [{ at: 600_500, value: 1 }], [{ at: 700_500, value: 1 }, { at: 720_500, value: 1 }]]
  const { x, ticks, gaps } = timeAxis(lines, 40, 340)
  const at = lines.flatMap((line, n) => line.map((point) => x(n, point.at)))
  expect(at).toEqual([...at].sort((a, b) => a - b))
  expect(at[0]).toBeGreaterThanOrEqual(40)
  expect(at.at(-1)).toBeLessThanOrEqual(340)
  expect(gaps.every((gap) => gap.width > 10 && gap.width < 30)).toBe(true)
  expect(ticks.length).toBeGreaterThan(2)
  for (let n = 1; n < ticks.length; n++) expect(ticks[n]!.x - ticks[n - 1]!.x).toBeGreaterThan(25)
  const many = timeAxis(Array.from({ length: 60 }, (_, n) => [{ at: n * 5_000 + 500, value: 1 }]), 40, 340)
  expect(many.gaps.reduce((sum, gap) => sum + gap.width, 0)).toBeLessThan(151)
})

test('about is on every rate, and the estimated ones are whole numbers that keep the average between them', () => {
  expect(details({ estimated: true })).toContain('Average ~42 tok/s Highest ~58 tok/s Lowest ~30 tok/s')
  expect(details()).toContain('Highest, lowest and the graph are estimated from the length of the text.')
  expect(wholeLabels({ average: 9.4, highest: 9.4, lowest: 9.4 })).toEqual({ highest: '10', lowest: '9' })
  expect(wholeLabels({ average: 40.1, highest: 40.4, lowest: 39.8 })).toEqual({ highest: '40', lowest: '40' })
  expect(wholeLabels({ average: 40, highest: null, lowest: null })).toEqual({ highest: null, lowest: null })
})

test('there is no empty note', () => {
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><SpeedDetails speed={speed} /></QueryClientProvider>)
  expect(html).not.toMatch(/<p[^>]*><\/p>/)
})

test('a model that counted more than it sent is said', () => {
  const none = details({ average: null, highest: null, lowest: null, points: [], measured: 0, requests: 1, overcounted: true })
  expect(none).toContain('counted more tokens than it sent, and did not say which, so there is no speed')
  expect(none).not.toContain('piece by piece')
  expect(details({ overcounted: true, requests: 3 })).toContain('Those requests are not in the speed')
})
