import { Infinity as Endless, WifiOff, Zap } from 'lucide-react'
import { useEffect, useId, useState } from 'react'

import type { ModelMode } from '../../shared/config'
import type { ModelInfo, PersistentState } from '../../shared/types'
import { cx } from '../lib/cx'
import { COST_LIMIT_HELP, costLimitFrom, fastPrice, fastWords, persistentParts } from '../lib/modelModes'
import { Button, Input } from './ui'

const note = 'text-[11.5px] leading-snug text-faint max-md:text-[13px]'

/** The mark beside the level: how the next reply works. */
export const ModeMark = ({ mode }: { mode: ModelMode | '' }) => (mode === 'fast' ? <Zap className="size-3.5 shrink-0 text-accent" aria-label="Fast" /> : mode === 'persistent' ? <Endless className="size-3.5 shrink-0 text-accent" aria-label="Persistent" /> : null)

/** Fast and persistent, under the slider, with what each costs. */
export function ModelModes({ info, mode, costLimit, onChange, asking, onAsk }: { info: ModelInfo; mode: ModelMode | ''; costLimit: number; onChange: (mode: ModelMode | '', costLimit?: number) => void; /** The question before persistent work is open. */ asking: boolean; onAsk: (open: boolean) => void }) {
  const limitId = useId()
  const [limit, setLimit] = useState('')
  const [wrong, setWrong] = useState(false)
  useEffect(() => {
    if (!asking) return
    setLimit(costLimit ? String(costLimit) : '')
    setWrong(false)
  }, [asking, costLimit])

  if (asking && info.persistent) {
    const begin = () => {
      const value = costLimitFrom(limit)
      if (value === null) return setWrong(true)
      onChange('persistent', value)
      onAsk(false)
    }
    return (
      <div className="space-y-2.5">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium">
          <Endless className="size-4 text-accent" />
          Persistent mode
        </h3>
        <p className="text-[12.5px] leading-snug text-muted">
          {info.name} works on one task for up to 24 hours and can use many more tokens. Each reply goes on at OpenAI, also when Sir Code is closed, until it is done, you stop it or the time is over. A tool it needs waits until the app is open.
        </p>
        <p className="text-[12.5px] leading-snug text-muted">It decides itself how hard to think. What you write meanwhile is read after the step it is on.</p>
        <div>
          <label htmlFor={limitId} className="mb-1 block text-[12px] font-medium">
            Highest cost of a reply, in dollars (optional)
          </label>
          <Input
            id={limitId}
            inputMode="decimal"
            placeholder="No limit"
            value={limit}
            aria-invalid={wrong}
            autoFocus
            onChange={(event) => {
              setLimit(event.target.value)
              setWrong(false)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              begin()
            }}
          />
          <p className={cx('mt-1', note, wrong && 'text-danger')}>{wrong ? COST_LIMIT_HELP : 'It stops after the step that reaches this, so it can cost a little more. What it did is kept.'}</p>
        </div>
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={() => onAsk(false)}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" onClick={begin}>
            Turn on
          </Button>
        </div>
      </div>
    )
  }

  const { fast } = info
  const words = fast && fastWords(fast, info.price)
  return (
    <div className="space-y-2.5">
      {fast && words && (
        <div>
          <button type="button" role="switch" aria-checked={mode === 'fast'} onClick={() => onChange(mode === 'fast' ? '' : 'fast')} className="flex w-full items-center gap-1.5 text-left text-[13px] max-md:min-h-11">
            <Zap className={cx('size-3.5', mode === 'fast' ? 'text-accent' : 'text-faint')} />
            <span className="font-medium">Fast</span>
            <span className="text-[11.5px] text-muted">{fastPrice(fast)}</span>
            <span aria-hidden className={cx('relative ml-auto h-5 w-9 shrink-0 rounded-full transition-colors', mode === 'fast' ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong')}>
              <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', mode === 'fast' ? 'left-[18px]' : 'left-0.5')} />
            </span>
          </button>
          <p className={cx('mt-1', note)}>
            {words.cost} {words.gain}
          </p>
          {words.own && <p className={cx('mt-0.5', note)}>{words.own}</p>}
        </div>
      )}
      {mode === 'persistent' && (
        <p className={note}>
          Persistent is on{costLimit ? `, up to $${costLimit} a reply` : ', with no highest cost'}. The model decides how hard to think.{' '}
          <button type="button" onClick={() => onAsk(true)} className="font-medium text-muted underline underline-offset-2 hover:text-fg">
            Change the limit
          </button>
        </p>
      )}
      {info.persistentByKey && <p className={note}>Persistent mode needs an OpenAI API key. Signing in with ChatGPT does not have it.</p>}
    </div>
  )
}

/** Turns persistent work on, which asks first, and off. */
export const PersistentButton = ({ on, onClick }: { on: boolean; onClick: () => void }) => (
  <button
    type="button"
    aria-pressed={on}
    aria-label="Persistent mode"
    title="Works on one task for up to 24 hours and can use many more tokens"
    onClick={onClick}
    className={cx('grid size-7 shrink-0 place-items-center rounded-tile transition-colors max-md:size-11', on ? 'bg-accent-soft text-accent' : 'text-faint hover:bg-surface-2 hover:text-fg')}
  >
    <Endless className="size-4" />
  </button>
)

/** Where a persistent reply stands, over the message box for as long as it works. */
export function PersistentStatus({ state, waiting }: { state: PersistentState; /** A card waits for the person's answer. */ waiting: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-tile border border-line bg-surface px-3 py-2 text-[12px] text-muted">
      <Endless className="size-3.5 shrink-0 text-accent" />
      <span className="font-medium text-fg">Persistent</span>
      <span className="tabular-nums" title="Tokens and cost are counted after each step">
        {persistentParts(state, now).join(' · ')}
      </span>
      {state.lost && (
        <span className="inline-flex items-center gap-1 text-warning">
          <WifiOff className="size-3" />
          No connection. The work goes on at OpenAI.
        </span>
      )}
      {waiting && !state.lost && <span className="text-warning">The time goes on while it waits for you.</span>}
    </div>
  )
}
