import { expect, test } from 'bun:test'

import { formatDecisions, parseDecide, readAnswers, runDecide, wireQuestions, type DecideDeps } from '../src/worker/decide'

const ok = (input: unknown) => {
  const parsed = parseDecide(input)
  if ('error' in parsed) throw new Error(parsed.error)
  return parsed
}
const yes = { id: 'broken', type: 'yes_no', question: 'Is it broken?' }
const topic = { id: 'topic', type: 'choice', question: 'Topic?', options: ['billing', { name: 'delivery', description: 'Shipping' }] }
const tags = { id: 'tags', type: 'multiple_choice', question: 'Which apply?', options: ['angry', 'urgent'] }
const score = { id: 'level', type: 'score', question: 'How urgent?', levels: ['low', 'mid', 'high'] }
const box = { id: 'where', type: 'box', question: 'Find the logo' }

const ACCESS = [{ url: 'https://opencode.ai/inference/go', token: 't', headers: {} }]
const deps = (reply: (body: { model: string; state: unknown; questions: Record<string, { type: string }> }, call: number) => [number, unknown]) => {
  const calls: { model: string; state: unknown; questions: Record<string, { type: string }> }[] = []
  const value: DecideDeps = {
    access: ACCESS,
    readText: async (path) => ({ text: `text of ${path}` }),
    readImage: async (path) => ({ dataUrl: `data:image/png;base64,${path}`, scaleX: 2, scaleY: 1 }),
    pause: async () => {},
    fetcher: (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body)
      calls.push(body)
      const [status, answer] = reply(body, calls.length)
      return new Response(JSON.stringify(answer), { status })
    }) as unknown as typeof fetch,
  }
  return { value, calls }
}
const allYes = (body: { questions: Record<string, unknown> }): [number, unknown] => [
  200,
  { answers: Object.fromEntries(Object.keys(body.questions).map((id) => [id, { type: 'noul', noul: 0.9 }])), usage: { input_tokens: 10, opencode: { list_cost: 0.001 } } },
]

test('each question type becomes what the model takes', () => {
  const { shared } = ok({ questions: [yes, topic, tags, score, box], images: ['a.png'] })
  const wire = wireQuestions(shared.questions)
  expect(wire.broken).toEqual({ type: 'noul', instructions: 'Is it broken?' })
  expect(wire.topic).toEqual({ type: 'choice', instructions: 'Topic?', criteria: { billing: null, delivery: 'Shipping' } })
  expect(wire.level).toEqual({ type: 'score', instructions: 'How urgent?', criteria: ['low', 'mid', 'high'] })
  expect(wire.where).toEqual({ type: 'box', instructions: 'Find the logo' })
  expect(Object.keys(wire).filter((key) => key.startsWith('tags'))).toHaveLength(2)
})

test('answers come back in one plain shape', () => {
  const { shared } = ok({ questions: [yes, topic, tags, score, box], images: ['a.png'] })
  const answers = readAnswers(shared.questions, {
    broken: { noul: 0.97 },
    topic: { choice: 'delivery', confidence: 0.8, probabilities: { billing: 0.1, delivery: 0.9 } },
    'tags#0': { noul: 0.8 },
    'tags#1': { noul: 0.2 },
    level: { score: 1.3, confidence: 0.5, probabilities: { 0: 0.1, 1: 0.5, 2: 0.4 } },
    where: { box: { left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 }, confidence: 0.9 },
  }, { scaleX: 2, scaleY: 1 })
  expect(answers.broken).toEqual({ answer: true, probability: 0.97 })
  expect(answers.topic).toMatchObject({ answer: 'delivery', confidence: 0.8 })
  expect(answers.tags).toEqual({ answer: ['angry'], probabilities: { angry: 0.8, urgent: 0.2 } })
  expect(answers.level).toMatchObject({ answer: 1.3, level: 'mid' })
  expect(answers.where).toMatchObject({ answer: { left: 0.2, top: 0.2, right: 0.6, bottom: 0.4 } })
})

test('unclear input is refused with a reason', () => {
  const error = (input: unknown) => (parseDecide(input) as { error?: string }).error ?? ''
  expect(error({ text: 'x' })).toContain('question')
  expect(error({ questions: [yes] })).toContain('Nothing to judge')
  expect(error({ text: 'x', questions: [{ ...topic, options: [] }] })).toContain('options')
  expect(error({ text: 'x', questions: [{ ...topic, options: ['a', 'a'] }] })).toContain('twice')
  expect(error({ text: 'x', questions: [{ ...score, levels: Array(11).fill('a') }] })).toContain('2 to 10')
  expect(error({ text: 'x', questions: [yes, yes] })).toContain('twice')
  expect(error({ text: 'x', questions: [box] })).toContain('image')
  expect(error({ text: 'x', questions: [{ type: 'guess', question: 'a' }] })).toContain('yes_no')
  expect(error({ items: [{ id: 'a', text: 'x' }, { id: 'b', text: 'y', questions: [yes] }] })).toContain('"a"')
})

test('one question for many items, and separate tasks in one call', async () => {
  const { value, calls } = deps(allYes)
  const run = await runDecide(ok({ questions: [yes], text: 'Context', items: [{ id: 'a', text: 'one' }, 'two', { id: 'c', files: ['n.md'], questions: [{ id: 'own', type: 'yes_no', question: 'Own?' }] }] }), value)
  expect(run.items.map((item) => item.id)).toEqual(['a', '2', 'c'])
  expect(calls).toHaveLength(3)
  expect(calls[0].state).toBe('Context\n\none')
  expect(String(calls[2].state)).toContain('text of n.md')
  expect(Object.keys(run.items[2].answers ?? {})).toEqual(['broken', 'own'])
  expect(Object.keys(run.items[0].answers ?? {})).toEqual(['broken'])
  expect(run.cost).toBeCloseTo(0.003)
})

test('pictures travel as parts, named, in order', async () => {
  const { value, calls } = deps(allYes)
  await runDecide(ok({ questions: [yes], text: 'Look', images: ['a.png', 'b.png'] }), value)
  expect(calls[0].state).toEqual([
    { type: 'text', text: 'Look' },
    { type: 'text', text: 'Image 1 (a.png):' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,a.png' } },
    { type: 'text', text: 'Image 2 (b.png):' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,b.png' } },
  ])
})

test('too much for one request: questions are split, then a larger model takes over', async () => {
  const split = deps((body) => (Object.keys(body.questions).length > 1 ? [400, { detail: { error_type: 'max_tokens_exceeded' } }] : allYes(body)))
  const run = await runDecide(ok({ text: 'x', questions: [yes, { ...yes, id: 'b' }] }), split.value)
  expect(Object.keys(run.items[0].answers ?? {})).toEqual(['broken', 'b'])

  const large = deps((body) => (body.model.startsWith('jev') ? [400, { detail: { error_type: 'max_tokens_exceeded' } }] : allYes(body)))
  const bigger = await runDecide(ok({ text: 'x', questions: [yes] }), large.value)
  expect(bigger.items[0].model).toBe('gemini-decision-2')

  const chosen = await runDecide(ok({ text: 'x', model: 'jev-1.16', questions: [yes] }), large.value)
  expect(chosen.items[0].error).toContain('too much')
})

test('a busy provider is asked again; one bad item does not lose the others', async () => {
  const busy = deps((body, call) => (call === 1 ? [429, {}] : allYes(body)))
  expect((await runDecide(ok({ text: 'x', questions: [yes] }), busy.value)).items[0].answers).toBeDefined()
  const mixed = deps((body) => (body.state === 'bad' ? [400, { error: { message: 'Broken input' } }] : allYes(body)))
  const run = await runDecide(ok({ questions: [yes], items: ['bad', 'good'] }), mixed.value)
  expect(run.items[0].error).toContain('Broken input')
  expect(run.items[1].answers).toBeDefined()
})

test('the text is short, the file is complete', async () => {
  const { value } = deps(allYes)
  const outcome = formatDecisions(await runDecide(ok({ questions: [yes], items: ['one', 'two'] }), value))
  expect(outcome.output).toContain('1: broken = yes (90%)')
  expect(outcome.file?.summary).toContain('broken: 2 yes, 0 no')
  expect(JSON.parse(outcome.file!.text).items[1]).toEqual({ id: '2', answers: { broken: { answer: true, probability: 0.9 } } })
})
