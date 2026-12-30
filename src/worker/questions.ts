// The ask_questions tool: the model's questions, the person's answers, and the
// text the model reads back.
//
// The questions travel to the app over the reply's event stream, the app shows
// them in a popup, and the answers come back through POST /api/questions/:id.
// The waiting reply polls the row this module's parsers write.

import type { Question, QuestionAnswer, QuestionOption, QuestionRequest } from '../shared/types'

/** A safety cap, not a limit the model is told about: it may ask what it needs. */
export const MAX_QUESTIONS = 50
/** How many options one question may offer. */
export const MAX_OPTIONS = 10
/** How long the person's own answer may be. */
export const MAX_ANSWER_TEXT = 2000

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : ''

/** The person's own words: line breaks stay, control characters do not. */
const ownText = (value: unknown) =>
  typeof value === 'string'
    ? value
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
        .trim()
        .slice(0, MAX_ANSWER_TEXT)
        .trim()
    : ''

/** The id itself, or with a number behind it when the model used it before. */
function uniqueId(wanted: string, taken: Set<string>): string {
  let id = wanted
  for (let n = 2; taken.has(id); n++) id = `${wanted.slice(0, 36).trim()}-${n}`
  taken.add(id)
  return id
}

const recordOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

/**
 * Turns a tool call's input into the questions the popup shows, or null when
 * the input cannot be asked (no questions, no title, fewer than two options).
 */
export function questionRequest(input: unknown, id: string): QuestionRequest | null {
  const list = recordOf(input).questions
  if (!Array.isArray(list)) return null
  const questions: Question[] = []
  const questionIds = new Set<string>()
  for (const [index, raw] of list.slice(0, MAX_QUESTIONS).entries()) {
    const entry = recordOf(raw)
    const title = text(entry.title, 160) || text(entry.question, 160)
    const options: QuestionOption[] = []
    const optionIds = new Set<string>()
    const rawOptions = Array.isArray(entry.options) ? entry.options : []
    for (const [at, rawOption] of rawOptions.slice(0, MAX_OPTIONS).entries()) {
      const option = recordOf(rawOption)
      const label = text(option.label, 120) || text(option.title, 120) || text(rawOption, 120)
      if (!label) continue
      const description = text(option.description, 300)
      const optionId = uniqueId(text(option.id, 40) || `o${at + 1}`, optionIds)
      options.push({ id: optionId, label, ...(description ? { description } : {}) })
    }
    if (!title || options.length < 2) continue
    const description = text(entry.description, 500)
    questions.push({
      id: uniqueId(text(entry.id, 40) || `q${index + 1}`, questionIds),
      title,
      ...(description ? { description } : {}),
      multiple: entry.multiple === true,
      options,
    })
  }
  return questions.length ? { id, questions } : null
}

/**
 * Reads the answer the app posted, ignoring anything malformed. Skipping every
 * question is an answer too; only an empty list is not.
 */
export function parseAnswers(value: unknown): QuestionAnswer[] | null {
  const list = Array.isArray(value) ? value : recordOf(value).answers
  if (!Array.isArray(list)) return null
  const answers: QuestionAnswer[] = []
  for (const raw of list.slice(0, MAX_QUESTIONS)) {
    const entry = recordOf(raw)
    const questionId = text(entry.questionId, 40)
    const rawPicked = Array.isArray(entry.optionIds) ? entry.optionIds : []
    const optionIds = rawPicked.map((option) => text(option, 40)).filter(Boolean).slice(0, MAX_OPTIONS)
    if (!questionId) continue
    if (entry.skipped === true) {
      answers.push({ questionId, optionIds: [], skipped: true })
      continue
    }
    const own = ownText(entry.text)
    answers.push({ questionId, optionIds, ...(own ? { text: own } : {}) })
  }
  return answers.length ? answers : null
}

const SKIPPED = 'skipped (they do not want to answer or do not know; decide yourself or say what you assumed)'

/** One question's answer in words. A one-choice question has a single answer. */
function answerText(question: Question, answer: QuestionAnswer | undefined): string {
  if (answer?.skipped) return SKIPPED
  const labels = (answer?.optionIds ?? [])
    .map((id) => question.options.find((option) => option.id === id)?.label)
    .filter((label): label is string => Boolean(label))
  // Further lines are indented, so they stay inside this question's bullet.
  const own = answer?.text ? `own answer: "${answer.text.replace(/\n/g, '\n  ')}"` : ''
  if (!question.multiple) return own || labels[0] || 'no answer'
  return [labels.join(', '), own].filter(Boolean).join('; ') || 'no answer'
}

/**
 * What the model reads after the person answered: each question with the
 * options they chose, their own words or a skip, so it can continue without
 * asking again.
 */
export function answersForModel(request: QuestionRequest, answers: QuestionAnswer[]): string {
  const lines = request.questions.map(
    (question) => `- ${question.title}: ${answerText(question, answers.find((entry) => entry.questionId === question.id))}`,
  )
  return [
    'The person answered your questions.',
    ...lines,
    'Use these answers from now on and do not ask the same thing again.',
  ].join('\n')
}
