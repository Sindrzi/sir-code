// The steps of the question card: which question is on screen, what has been
// answered so far, and when to move on. Pure, so the card only draws it.
//
// `step` counts the questions; one past the last is the review. A single
// question has no review: it is answered and sent from the same view.

import type { Question, QuestionAnswer, QuestionRequest } from '../../shared/types'

export interface Draft {
  optionIds: string[]
  /** What was typed in the Other field. Kept even while another choice wins. */
  text: string
  /** True while the typed text is part of the answer. */
  other: boolean
  skipped: boolean
}

export interface QuestionsState {
  step: number
  drafts: Record<string, Draft>
  /** Set while one answer is being changed from the review, to return there. */
  editing: boolean
}

const EMPTY: Draft = { optionIds: [], text: '', other: false, skipped: false }

export const startQuestions = (): QuestionsState => ({ step: 0, drafts: {}, editing: false })

export const draftFor = (state: QuestionsState, question: Question): Draft => state.drafts[question.id] ?? EMPTY

export const onReview = (request: QuestionRequest, state: QuestionsState) =>
  request.questions.length > 1 && state.step >= request.questions.length

/** Whether a question has an answer or was skipped. */
export function isDone(request: QuestionRequest, state: QuestionsState, at: number): boolean {
  const question = request.questions[at]
  if (!question) return false
  const draft = draftFor(state, question)
  return draft.skipped || draft.optionIds.length > 0 || (draft.other && draft.text.trim().length > 0)
}

export const allDone = (request: QuestionRequest, state: QuestionsState) =>
  request.questions.every((_, at) => isDone(request, state, at))

/** The next question, or the review after the last one or a change made from it. */
function advance(request: QuestionRequest, state: QuestionsState): QuestionsState {
  const total = request.questions.length
  if (total === 1) return state
  return { ...state, step: state.editing ? total : Math.min(state.step + 1, total), editing: false }
}

const write = (state: QuestionsState, question: Question, change: Partial<Draft>): QuestionsState => ({
  ...state,
  drafts: { ...state.drafts, [question.id]: { ...draftFor(state, question), skipped: false, ...change } },
})

/** Picks an option. One choice moves on at once; several toggle and wait for Next. */
export function chooseOption(request: QuestionRequest, state: QuestionsState, optionId: string): QuestionsState {
  const question = request.questions[state.step]
  if (!question) return state
  if (!question.multiple) return advance(request, write(state, question, { optionIds: [optionId], other: false }))
  const chosen = draftFor(state, question).optionIds
  return write(state, question, {
    optionIds: chosen.includes(optionId) ? chosen.filter((id) => id !== optionId) : [...chosen, optionId],
  })
}

/** Typing in the Other field: it joins several choices and replaces a single one. */
export function setText(request: QuestionRequest, state: QuestionsState, text: string): QuestionsState {
  const question = request.questions[state.step]
  if (!question) return state
  const other = text.trim().length > 0
  return write(state, question, { text, other, ...(other && !question.multiple ? { optionIds: [] } : {}) })
}

/** The mark beside the Other field: turns text already typed on, or off again. */
export function toggleOther(request: QuestionRequest, state: QuestionsState): QuestionsState {
  const question = request.questions[state.step]
  if (!question) return state
  const draft = draftFor(state, question)
  if (!draft.text.trim()) return state
  return question.multiple
    ? write(state, question, { other: !draft.other })
    : write(state, question, { other: true, optionIds: [] })
}

export function skip(request: QuestionRequest, state: QuestionsState): QuestionsState {
  const question = request.questions[state.step]
  if (!question) return state
  return advance(request, write(state, question, { optionIds: [], other: false, skipped: true }))
}

/** Next: only past a question that is answered or skipped. */
export const forward = (request: QuestionRequest, state: QuestionsState): QuestionsState =>
  isDone(request, state, state.step) ? advance(request, state) : state

export const back = (state: QuestionsState): QuestionsState => ({ ...state, step: Math.max(0, state.step - 1), editing: false })

export const editFromReview = (state: QuestionsState, at: number): QuestionsState => ({ ...state, step: at, editing: true })

/** The answers as they are sent: one for every question, in order. */
export function toAnswers(request: QuestionRequest, state: QuestionsState): QuestionAnswer[] {
  return request.questions.map((question) => {
    const draft = draftFor(state, question)
    if (draft.skipped) return { questionId: question.id, optionIds: [], skipped: true }
    const text = draft.other ? draft.text.trim() : ''
    return { questionId: question.id, optionIds: draft.optionIds, ...(text ? { text } : {}) }
  })
}

/** A, B, C… for the option at this place. */
export const letterFor = (index: number) => String.fromCharCode(65 + index)

/** Which option a key picks (A or 1 is the first, 0 the tenth), or -1. */
export function optionIndexForKey(key: string, count: number): number {
  let index = -1
  if (/^[a-z]$/i.test(key)) index = key.toUpperCase().charCodeAt(0) - 65
  else if (/^[0-9]$/.test(key)) index = key === '0' ? 9 : Number(key) - 1
  return index < count ? index : -1
}
