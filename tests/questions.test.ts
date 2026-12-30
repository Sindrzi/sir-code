import { expect, test } from 'bun:test'

import {
  allDone,
  chooseOption,
  editFromReview,
  forward,
  back,
  isDone,
  letterFor,
  onReview,
  optionIndexForKey,
  setText,
  skip,
  startQuestions,
  toAnswers,
  toggleOther,
} from '../src/app/lib/questionSteps'
import type { QuestionRequest } from '../src/shared/types'
import { MAX_OPTIONS, MAX_QUESTIONS, answersForModel, parseAnswers, questionRequest } from '../src/worker/questions'

const options = [{ label: 'Red' }, { label: 'Blue' }, { label: 'Green' }]
const ask = (questions: unknown[]) => questionRequest({ questions }, 'call') as QuestionRequest

// ---------- reading the model's questions

test('more than five questions and up to ten options are kept, with a safety cap', () => {
  const many = (count: number) => Array.from({ length: count }, (_, at) => ({ title: `Q ${at}`, options }))
  expect(ask(many(12)).questions).toHaveLength(12)
  expect(MAX_QUESTIONS).toBe(50)
  expect(ask(many(60)).questions).toHaveLength(50)
  expect(MAX_OPTIONS).toBe(10)
  const wide = ask([{ title: 'Wide', options: Array.from({ length: 14 }, (_, at) => `Option ${at}`) }])
  expect(wide.questions[0].options).toHaveLength(10)
})

test('repeated question and option ids become unique and survive the way back', () => {
  const long = `${'x'.repeat(39)} y`
  const request = ask([
    { id: 'q2', title: 'One', options },
    { title: 'Two', options },
    { id: 'q2', title: 'Three', options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }, { id: 'o1', label: 'C' }] },
    { id: long, title: 'Four', options },
    { id: long, title: 'Five', options },
  ])
  const ids = request.questions.map((question) => question.id)
  expect(new Set(ids).size).toBe(5)
  const optionIds = request.questions[2].options.map((option) => option.id)
  expect(new Set(optionIds).size).toBe(3)
  // The answers route cleans ids the same way, so every one must still match.
  const back = parseAnswers(ids.map((questionId) => ({ questionId, optionIds })))
  expect(back?.map((answer) => answer.questionId)).toEqual(ids)
  expect(back?.[0].optionIds).toEqual(optionIds)
})

// ---------- reading the person's answers

test('own text keeps its line breaks and is trimmed and capped', () => {
  const [answer] = parseAnswers([{ questionId: 'q1', optionIds: [], text: '  first line\r\n\r\n  second\u0000 line \n' }])!
  expect(answer.text).toBe('first line\n\n  second line')
  expect(parseAnswers([{ questionId: 'q1', text: 'a'.repeat(3000) }])![0].text).toHaveLength(2000)
  expect(parseAnswers([{ questionId: 'q1', optionIds: ['o1'], text: '   ' }])![0]).toEqual({ questionId: 'q1', optionIds: ['o1'] })
  expect(parseAnswers([{ questionId: 'q1', optionIds: ['o1'], text: 7, skipped: 'yes' }])![0]).toEqual({ questionId: 'q1', optionIds: ['o1'] })
})

test('a skipped answer carries nothing else, and all skipped is still an answer', () => {
  expect(parseAnswers([{ questionId: 'q1', optionIds: ['o1'], text: 'x', skipped: true }, { questionId: 'q2', skipped: true }])).toEqual([
    { questionId: 'q1', optionIds: [], skipped: true },
    { questionId: 'q2', optionIds: [], skipped: true },
  ])
  expect(parseAnswers([])).toBeNull()
  expect(parseAnswers('nope')).toBeNull()
  expect(parseAnswers(Array.from({ length: 50 }, (_, at) => ({ questionId: `q${at}`, skipped: true })))).toHaveLength(50)
})

// ---------- what the model reads

test('the model reads options, own answers, both, and skips', () => {
  const request = ask([
    { title: 'Colour?', options },
    { title: 'Extras?', multiple: true, options },
    { title: 'Name?', options },
    { title: 'Deadline?', options },
  ])
  const text = answersForModel(request, [
    { questionId: 'q1', optionIds: ['o2'] },
    { questionId: 'q2', optionIds: ['o1', 'o3'], text: 'and gold' },
    { questionId: 'q3', optionIds: [], text: 'Sir\nCode' },
    { questionId: 'q4', optionIds: [], skipped: true },
  ])
  expect(text).toContain('- Colour?: Blue\n')
  expect(text).toContain('- Extras?: Red, Green; own answer: "and gold"\n')
  expect(text).toContain('- Name?: own answer: "Sir\n  Code"\n')
  expect(text).toContain('- Deadline?: skipped (they do not want to answer or do not know; decide yourself or say what you assumed)\n')
})

test('a one-choice question reads as one answer, and a missing answer is said so', () => {
  const request = ask([{ title: 'One?', options }, { title: 'Two?', options }])
  const text = answersForModel(request, [{ questionId: 'q1', optionIds: ['o1', 'o2'] }])
  expect(text).toContain('- One?: Red\n')
  expect(text).toContain('- Two?: no answer\n')
})

// ---------- stepping through the card

const three = ask([{ title: 'A', options }, { title: 'B', multiple: true, options }, { title: 'C', options }])
const one = ask([{ title: 'Only', options }])

test('one choice moves on at once, several wait for Next, and the end is the review', () => {
  let state = chooseOption(three, startQuestions(), 'o2')
  expect(state.step).toBe(1)
  state = chooseOption(three, state, 'o1')
  state = chooseOption(three, state, 'o3')
  expect(state.step).toBe(1)
  state = forward(three, state)
  expect(state.step).toBe(2)
  expect(allDone(three, state)).toBe(false)
  state = chooseOption(three, state, 'o1')
  expect(onReview(three, state)).toBe(true)
  expect(allDone(three, state)).toBe(true)
  expect(toAnswers(three, state)).toEqual([
    { questionId: 'q1', optionIds: ['o2'] },
    { questionId: 'q2', optionIds: ['o1', 'o3'] },
    { questionId: 'q3', optionIds: ['o1'] },
  ])
})

test('an unanswered question cannot be passed without a skip', () => {
  const start = startQuestions()
  expect(forward(three, start)).toEqual(start)
  const skipped = skip(three, start)
  expect(skipped.step).toBe(1)
  expect(toAnswers(three, skipped)[0]).toEqual({ questionId: 'q1', optionIds: [], skipped: true })
  // Going back and answering takes the skip away.
  const answered = chooseOption(three, back(skipped), 'o1')
  expect(toAnswers(three, answered)[0]).toEqual({ questionId: 'q1', optionIds: ['o1'] })
})

test('a single question has no review: it stays put and is ready to send', () => {
  const state = chooseOption(one, startQuestions(), 'o1')
  expect(state.step).toBe(0)
  expect(onReview(one, state)).toBe(false)
  expect(allDone(one, state)).toBe(true)
  expect(skip(one, startQuestions()).step).toBe(0)
  expect(forward(one, state).step).toBe(0)
})

test('own text replaces a single choice, joins several, and is kept when an option wins', () => {
  let state = setText(one, chooseOption(one, startQuestions(), 'o1'), 'Purple ')
  expect(toAnswers(one, state)).toEqual([{ questionId: 'q1', optionIds: [], text: 'Purple' }])
  state = chooseOption(one, state, 'o2')
  expect(toAnswers(one, state)).toEqual([{ questionId: 'q1', optionIds: ['o2'] }])
  // The typed words are still there: choosing Other again brings them back.
  state = toggleOther(one, state)
  expect(toAnswers(one, state)).toEqual([{ questionId: 'q1', optionIds: [], text: 'Purple' }])
  expect(isDone(one, setText(one, state, '  '), 0)).toBe(false)

  const second = { ...startQuestions(), step: 1 }
  const both = setText(three, chooseOption(three, second, 'o1'), 'gold')
  expect(toAnswers(three, both)[1]).toEqual({ questionId: 'q2', optionIds: ['o1'], text: 'gold' })
  expect(toAnswers(three, toggleOther(three, both))[1]).toEqual({ questionId: 'q2', optionIds: ['o1'] })
})

test('changing an answer from the review returns to the review', () => {
  let state = startQuestions()
  for (let at = 0; at < 3; at++) state = skip(three, state)
  expect(onReview(three, state)).toBe(true)
  state = editFromReview(state, 0)
  expect(state.step).toBe(0)
  state = chooseOption(three, state, 'o3')
  expect(onReview(three, state)).toBe(true)
  expect(back(state).step).toBe(2)
})

test('letters and numbers pick options', () => {
  expect(letterFor(0)).toBe('A')
  expect(letterFor(9)).toBe('J')
  expect(optionIndexForKey('b', 3)).toBe(1)
  expect(optionIndexForKey('C', 3)).toBe(2)
  expect(optionIndexForKey('d', 3)).toBe(-1)
  expect(optionIndexForKey('1', 3)).toBe(0)
  expect(optionIndexForKey('0', 10)).toBe(9)
  expect(optionIndexForKey('0', 3)).toBe(-1)
  expect(optionIndexForKey('Enter', 10)).toBe(-1)
})
