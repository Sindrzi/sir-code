import { Check, Plus } from 'lucide-react'
import { useState } from 'react'

import { MAX_ANSWER, MAX_ANSWERS, cleanAnswers, type ProfileQuestion } from '../../shared/profile'
import { cx } from '../lib/cx'
import { inputClass } from './ui'

const same = (one: string, two: string) => one.toLocaleLowerCase() === two.toLocaleLowerCase()

/**
 * Ready-made answers to click, with the person's own beside them. An own answer
 * joins when its box is left, or, with `onTyping`, when the page takes it: a new
 * answer appearing under the pointer would move the button being pressed.
 */
export function Choices({ question, value, onChange, onTyping, center }: { question: Extract<ProfileQuestion, { options: string[] }>; value: string[]; onChange: (value: string[]) => void; onTyping?: (own: string) => void; center?: boolean }) {
  const [own, setOwnText] = useState('')
  const setOwn = (text: string) => {
    setOwnText(text)
    onTyping?.(text)
  }
  const one = question.kind === 'one'
  const options = [...question.options, ...value.filter((answer) => !question.options.some((option) => same(option, answer)))]
  const full = !one && value.length >= MAX_ANSWERS
  const toggle = (option: string) => {
    const chosen = value.some((answer) => same(answer, option))
    if (chosen) onChange(value.filter((answer) => !same(answer, option)))
    else if (one) onChange([option])
    else if (!full) onChange([...value, option])
  }
  const add = () => {
    if (own.trim() && !full) onChange(cleanAnswers([...value, own]))
    setOwn('')
  }
  return (
    <div role="group" aria-label={question.label} className={cx('flex flex-wrap gap-2', center && 'justify-center')}>
      {options.map((option) => {
        const chosen = value.some((answer) => same(answer, option))
        return (
          <button
            key={option}
            type="button"
            aria-pressed={chosen}
            onClick={() => toggle(option)}
            className={cx(
              'round inline-flex h-9 max-w-full items-center gap-1.5 rounded-full border px-3.5 text-[13.5px] transition-colors',
              chosen ? 'border-fg bg-fg text-bg' : 'border-line-strong bg-surface text-fg hover:border-fg/30 hover:bg-surface-2',
            )}
          >
            {chosen && <Check className="size-3.5 shrink-0" strokeWidth={2.5} aria-hidden />}
            <span className="truncate">{option}</span>
          </button>
        )
      })}
      {'own' in question && question.own && !full && (
        <span className="relative">
          <Plus className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
          <input
            value={own}
            maxLength={MAX_ANSWER}
            aria-label={question.own}
            placeholder={question.own}
            onChange={(event) => setOwn(event.target.value)}
            onBlur={onTyping ? undefined : add}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || !own.trim()) return
              // Here Enter adds the answer; an empty box lets it go on to the next question.
              event.preventDefault()
              event.stopPropagation()
              add()
            }}
            className={cx(inputClass, 'round w-44 rounded-full pl-8')}
          />
        </span>
      )}
    </div>
  )
}
