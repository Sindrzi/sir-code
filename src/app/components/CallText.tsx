// Text of a tool call on the cards that ask for a yes: nothing in it is
// invisible, moved or below the fold without a word about it.

import { useEffect, useRef, useState } from 'react'

import { inOrder, shownLine, shownText } from '../../shared/shownText'
import { cx } from '../lib/cx'

/** Reads from left to right whatever stands in or around it; letters of other scripts keep their own way. */
const APART = 'min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] [unicode-bidi:isolate]'
/** About as many letters as a line of the card has, for a first guess before it is measured. */
const LINE = 60

export type CallPart = { label?: string; text: string; /** Sentences, whose words run as their language does. */ prose?: boolean }

/** A command, a path or a name, with its words in the order they are written in. */
const Ordered = ({ children }: { children: string }) =>
  inOrder(children).map(({ text, rtl }, index) =>
    rtl ? (
      <bdi dir="ltr" key={index}>
        {text}
      </bdi>
    ) : (
      text
    ),
  )

/** One value of a call within a sentence or a row. */
export const CallValue = ({ children, className }: { children: string; className?: string }) => (
  <bdi dir="ltr" className={cx('break-words [overflow-wrap:anywhere] [unicode-bidi:isolate]', className)}>
    <Ordered>{shownLine(children)}</Ordered>
  </bdi>
)

/**
 * Parts of a call, `rows` lines high at most. Each part has its label in a
 * column of its own, so none can pass for the next one.
 */
export function CallText({ parts, rows, className, call }: { parts: CallPart[]; rows: number; className?: string; /** It is what the call runs or sends. */ call?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const texts = parts.map(({ text, prose }) => shownText(text, prose))
  const lines = texts.flatMap((text) => text.split('\n'))
  const [more, setMore] = useState(() => lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / LINE)), 0) > rows)
  const whole = texts.join('\n')
  useEffect(() => {
    const element = box.current
    if (!element) return
    const measure = () => setMore(element.scrollHeight > element.clientHeight + 1)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(element)
    return () => watch.disconnect()
  }, [whole])
  return (
    <>
      {more && <p className="mt-1 font-sans text-[12px] font-medium text-warning">{lines.length > 1 ? `${lines.length} lines. ` : ''}Scroll to see all of it.</p>}
      <div ref={box} data-call-text={call} dir="ltr" tabIndex={more ? 0 : undefined} role={call ? 'group' : undefined} aria-label={call ? 'What it runs or sends' : undefined} style={{ maxHeight: `${rows * 1.625}em` }} className={cx('scrollbar-thin overflow-y-auto leading-relaxed', className)}>
        {parts.map(({ label, text, prose }, index) => (
          <div key={index} className={cx('flex gap-2.5', index > 0 && 'mt-1 border-t border-line pt-1')}>
            {label !== undefined && <span className="max-w-[40%] shrink-0 select-none font-sans text-faint [overflow-wrap:anywhere]">{shownLine(label)}</span>}
            <span data-part className={cx(APART, 'flex-1')}>
              {text === '' ? <em className="font-sans text-faint">empty</em> : prose ? texts[index] : <Ordered>{texts[index]}</Ordered>}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}
