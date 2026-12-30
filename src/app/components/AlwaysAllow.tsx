import { useId, useState } from 'react'

import type { RuleOffer, RuleScope } from '../../shared/rules'
import { cx } from '../lib/cx'
import { useSaveRule } from '../lib/rules'
import { CallValue } from './CallText'
import { Button } from './ui'

/** What to allow from now on, and where. Saving it also allows the call that waits. */
export function AlwaysAllow({ offer, onCancel, onSaved }: { offer: RuleOffer; onCancel: () => void; onSaved: () => unknown }) {
  const name = useId()
  const save = useSaveRule()
  const [option, setOption] = useState(0)
  const [scope, setScope] = useState<RuleScope>(offer.scopes.some((item) => item.id === 'project') ? 'project' : 'chat')
  const chosen = offer.options[option]
  return (
    <div className="mt-3 border-t border-line pt-3">
      <fieldset>
        <legend className="text-[12px] font-medium text-muted">Allow without asking</legend>
        <div className="mt-1.5 space-y-1">
          {offer.options.map((item, index) => (
            <label key={item.label} className="flex min-h-8 cursor-pointer items-start gap-2.5 rounded-tile px-2 py-1.5 text-[13px] hover:bg-surface-2">
              <input type="radio" name={`${name}-what`} checked={index === option} onChange={() => setOption(index)} className="mt-[3px] size-3.5 shrink-0 accent-current" />
              <CallValue className="min-w-0">{item.label}</CallValue>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="mt-2.5">
        <legend className="text-[12px] font-medium text-muted">Where</legend>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {offer.scopes.map((item) => (
            <label
              key={item.id}
              className={cx(
                'flex h-8 cursor-pointer items-center rounded-control border px-3 text-[12.5px] transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-line-strong',
                scope === item.id ? 'border-fg bg-surface-2 font-medium text-fg' : 'border-line text-muted hover:text-fg',
              )}
            >
              <input type="radio" name={`${name}-where`} checked={scope === item.id} onChange={() => setScope(item.id)} className="sr-only" />
              {item.label}
            </label>
          ))}
        </div>
      </fieldset>
      {save.error && <p className="mt-2 text-[12px] text-danger">{save.error.message}</p>}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <p className="min-w-0 flex-1 basis-full sm:basis-40 text-[11.5px] text-faint">An allowed program can do anything its own scripts say, and the assistant can edit those. Change it later in Settings → Security.</p>
        <Button size="sm" onClick={onCancel}>
          Back
        </Button>
        <Button
          variant="primary"
          size="sm"
          loading={save.isPending}
          onClick={() => save.mutate({ effect: 'allow', tool: chosen.tool, matches: chosen.matches, scope, conversationId: offer.conversationId }, { onSuccess: () => void onSaved() })}
        >
          Always allow
        </Button>
      </div>
    </div>
  )
}
