import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronLeft, ChevronRight, Loader2, MessageSquare } from 'lucide-react'

import type { Question, QuestionAnswer, QuestionRequest } from '../../shared/types'
import {
  allDone,
  back,
  chooseOption,
  draftFor,
  editFromReview,
  forward,
  isDone,
  letterFor,
  onReview,
  optionIndexForKey,
  setText,
  skip,
  startQuestions,
  toAnswers,
  toggleOther,
  type QuestionsState,
} from '../lib/questionSteps'

/** How long a fresh step ignores input, so a double click answers one question. */
const SETTLE = 250

const primary =
  'inline-flex h-8 items-center gap-1.5 rounded-control bg-fg px-3 text-[12.5px] font-medium text-bg transition-colors hover:bg-fg/90 disabled:opacity-40'
const secondary =
  'h-8 rounded-control border border-line px-3 text-[12.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50'
const arrow =
  'grid size-7 place-items-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-35'

const isField = (element: Element | null): element is HTMLInputElement | HTMLTextAreaElement =>
  element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement

/** The square or round mark of a choice: its letter, or a tick once chosen. */
function Mark({ letter, selected, multiple }: { letter?: string; selected: boolean; multiple: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid size-5 shrink-0 place-items-center border text-[11px] font-medium leading-none ${
        multiple ? 'rounded-[6px]' : 'round rounded-full'
      } ${selected ? 'border-fg bg-fg text-bg' : 'border-line-strong text-muted'}`}
    >
      {selected ? <Check className="size-3" strokeWidth={3} /> : letter}
    </span>
  )
}

const rowStyle = (selected: boolean) =>
  `flex w-full items-start gap-2.5 rounded-tile border px-2.5 py-2 text-left transition-colors ${
    selected ? 'border-fg/30 bg-surface-2' : 'border-line hover:border-fg/20 hover:bg-surface-2'
  }`

/** The answer as the review shows it. */
function answerSummary(question: Question, answer: QuestionAnswer): string {
  const labels = question.options.filter((option) => answer.optionIds.includes(option.id)).map((option) => option.label)
  return [labels.join(', '), answer.text].filter(Boolean).join('\n')
}

/**
 * The popup for ask_questions, shown above the composer while the reply waits.
 * One question at a time: choosing an option, writing an own answer or skipping
 * moves to the next, and a review at the end sends all of them to the model.
 */
export function QuestionCard({
  request,
  onAnswer,
}: {
  request: QuestionRequest
  onAnswer: (answers: QuestionAnswer[]) => Promise<void>
}) {
  const [state, setState] = useState(startQuestions)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLParagraphElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const settledAt = useRef(0)
  const shown = useRef<number | null>(null)

  const total = request.questions.length
  const review = onReview(request, state)
  const at = Math.min(state.step, total - 1)
  const question = request.questions[at]

  useEffect(() => {
    if (shown.current === state.step) return
    const first = shown.current === null
    shown.current = state.step
    settledAt.current = performance.now() + SETTLE
    // The card appears on its own, so it must not take the caret from someone
    // in the middle of a sentence. After that the focus follows the questions.
    const active = document.activeElement
    if (first && isField(active) && active.value) return
    heading.current?.focus({ preventScroll: true })
  }, [state.step])

  if (!question) return null

  const draft = draftFor(state, question)
  const done = isDone(request, state, at)
  const settling = () => performance.now() < settledAt.current

  const go = (next: QuestionsState) => {
    if (sending || settling()) return
    setError(null)
    setState(next)
  }

  const send = async (from: QuestionsState) => {
    if (sending || settling() || !allDone(request, from)) return
    setSending(true)
    setError(null)
    try {
      await onAnswer(toAnswers(request, from))
    } catch {
      setError('Your answer did not reach the server. Try again.')
      setSending(false)
    }
  }

  /** Next, or send when there is nothing after this. */
  const proceed = () => {
    if (review || total === 1) void send(state)
    else go(forward(request, state))
  }

  const skipQuestion = () => {
    if (sending || settling()) return
    const next = skip(request, state)
    go(next)
    if (total === 1) void send(next)
  }

  const useOther = () => {
    go(toggleOther(request, state))
    field.current?.focus()
  }

  const moveFocus = (by: number) => {
    const stops = [...(card.current?.querySelectorAll<HTMLElement>('[data-choice]') ?? [])]
    if (!stops.length) return
    const current = stops.indexOf(document.activeElement as HTMLElement)
    const next = current < 0 ? (by > 0 ? 0 : stops.length - 1) : (current + by + stops.length) % stops.length
    stops[next].focus()
  }

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return
    const target = event.target as HTMLElement
    if (target === field.current) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        if (!event.repeat) proceed()
      }
      return
    }
    if (event.key === 'Enter') {
      // A focused button keeps its own Enter, except a ticked list: there it
      // continues, and Space is what toggles.
      const button = target.closest('button')
      if (button && !(button.getAttribute('role') === 'checkbox' && done)) {
        if (event.repeat) event.preventDefault()
        return
      }
      event.preventDefault()
      if (!event.repeat) proceed()
      return
    }
    if (review) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.repeat) return
    const index = optionIndexForKey(event.key, question.options.length)
    if (index >= 0) {
      event.preventDefault()
      go(chooseOption(request, state, question.options[index].id))
    } else if (event.key.toLowerCase() === 'o') {
      // Options stop at J, so O is always free for Other.
      event.preventDefault()
      field.current?.focus()
    }
  }

  const answers = review ? toAnswers(request, state) : []
  const role = question.multiple ? 'checkbox' : 'radio'

  return (
    <div
      ref={card}
      role="group"
      aria-label="Questions for you"
      tabIndex={-1}
      onKeyDown={onKey}
      className="phone-questions mb-2 flex max-h-[min(60dvh,640px)] flex-col rounded-card border border-line bg-surface p-3.5 shadow-card outline-none"
    >
      <div className="flex min-h-7 shrink-0 items-center gap-2.5">
        <span className="round grid size-7 shrink-0 place-items-center rounded-full bg-surface-2">
          <MessageSquare className="size-4 text-muted" />
        </span>
        <p className="min-w-0 flex-1 truncate text-[12px] font-medium text-muted">{total > 1 ? 'Questions for you' : 'A question for you'}</p>
        {total > 1 && (
          <div className="flex items-center gap-0.5">
            <button type="button" aria-label="Back" disabled={sending || state.step === 0} onClick={() => go(back(state))} className={arrow}>
              <ChevronLeft className="size-4" />
            </button>
            <span className="min-w-12 text-center text-[12px] tabular-nums text-muted">{review ? 'Review' : `${at + 1} of ${total}`}</span>
            <button
              type="button"
              aria-label="Forward"
              disabled={sending || review || !done}
              onClick={() => go(forward(request, state))}
              className={arrow}
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
        )}
      </div>

      {/* The part that scrolls; -mx and px leave room for the focus outline. */}
      <div key={state.step} className="scrollbar-thin -mx-1.5 mt-2 min-h-0 flex-1 overflow-y-auto px-1.5 pb-1">
        {review ? (
          <>
            <p ref={heading} tabIndex={-1} role="heading" aria-level={2} className="text-[13.5px] font-medium leading-snug outline-none">
              Check your answers
            </p>
            <p className="mt-0.5 text-[12.5px] leading-snug text-muted">Select one to change it.</p>
            <ul className="mt-2.5 space-y-1.5">
              {request.questions.map((entry, index) => {
                const summary = answers[index].skipped ? '' : answerSummary(entry, answers[index])
                return (
                  <li key={entry.id}>
                    <button type="button" disabled={sending} onClick={() => go(editFromReview(state, index))} className={rowStyle(false)}>
                      <span className="mt-px w-5 shrink-0 text-right text-[12px] tabular-nums text-faint">{index + 1}.</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[12px] leading-snug text-muted [overflow-wrap:anywhere]">{entry.title}</span>
                        <span
                          className={`mt-0.5 line-clamp-4 whitespace-pre-wrap text-[13px] leading-snug [overflow-wrap:anywhere] ${
                            summary ? 'font-medium' : 'text-faint'
                          }`}
                        >
                          {summary || 'Skipped'}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        ) : (
          <>
            <p
              ref={heading}
              tabIndex={-1}
              role="heading"
              aria-level={2}
              className="text-[13.5px] font-medium leading-snug outline-none [overflow-wrap:anywhere]"
            >
              {question.title}
            </p>
            {question.description && (
              <p className="mt-0.5 text-[12.5px] leading-snug text-muted [overflow-wrap:anywhere]">{question.description}</p>
            )}
            <div className="mt-2.5 space-y-1.5" role={question.multiple ? 'group' : 'radiogroup'} aria-label={question.title}>
              {question.options.map((option, index) => {
                const selected = draft.optionIds.includes(option.id)
                return (
                  <button
                    key={option.id}
                    type="button"
                    data-choice
                    role={role}
                    aria-checked={selected}
                    aria-keyshortcuts={letterFor(index)}
                    disabled={sending}
                    onClick={() => go(chooseOption(request, state, option.id))}
                    className={rowStyle(selected)}
                  >
                    <Mark letter={letterFor(index)} selected={selected} multiple={question.multiple} />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <span className="block text-[13px] font-medium leading-5">{option.label}</span>
                      {option.description && <span className="block text-[12px] leading-snug text-muted">{option.description}</span>}
                    </span>
                  </button>
                )
              })}
              <div className={`${rowStyle(draft.other)} cursor-text focus-within:border-line-strong`} onClick={() => field.current?.focus()}>
                <button
                  type="button"
                  data-choice
                  role={role}
                  aria-checked={draft.other}
                  aria-label="Other: your own answer"
                  aria-keyshortcuts="O"
                  disabled={sending}
                  onClick={(event) => {
                    event.stopPropagation()
                    useOther()
                  }}
                  className="flex shrink-0 items-center gap-2.5 rounded-[6px] text-[13px] font-medium leading-5"
                >
                  <Mark selected={draft.other} multiple={question.multiple} />
                  Other
                </button>
                <textarea
                  ref={field}
                  rows={1}
                  value={draft.text}
                  maxLength={2000}
                  disabled={sending}
                  placeholder="Type your own answer"
                  aria-label="Your own answer"
                  onChange={(event) => {
                    setError(null)
                    setState(setText(request, state, event.target.value))
                    // The field grows with the text; keep all of its row in sight.
                    event.target.parentElement?.scrollIntoView({ block: 'nearest' })
                  }}
                  className="scrollbar-thin block max-h-32 min-w-0 flex-1 resize-none bg-transparent text-[13px] leading-5 text-fg max-md:py-3 [field-sizing:content] placeholder:text-faint focus:outline-none"
                />
              </div>
            </div>
          </>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-2 shrink-0 text-[12px] text-danger">
          {error}
        </p>
      )}

      <div className="mt-2 flex shrink-0 items-center justify-between gap-2">
        <p className="min-w-0 text-[11.5px] leading-snug text-faint">
          {review ? 'Nothing is sent until you press Send all.' : question.multiple ? 'Choose any that apply.' : 'Choose one, or write your own.'}
        </p>
        <div className="flex shrink-0 gap-2">
          {!review && (
            <button type="button" disabled={sending} onClick={skipQuestion} className={secondary}>
              Skip
            </button>
          )}
          {/* One choice moves on by itself; the button is for an answer already there. */}
          {(review || total === 1 || question.multiple || done) && (
            <button type="button" disabled={sending || !(review || done)} onClick={proceed} className={primary}>
              {sending && <Loader2 className="size-3.5 animate-spin" />}
              {review ? 'Send all' : total === 1 ? 'Send' : 'Next'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
