import { KeyRound } from 'lucide-react'

import { secretOutcome } from '../../shared/secrets'
import type { ActivityStep } from '../../shared/types'

/** What became of the secrets a reply asked for. The steps themselves are folded away. */
export function SecretNotices({ steps }: { steps: ActivityStep[] }) {
  const ended = steps.flatMap((step) => {
    const outcome = step.kind === 'tool' && step.tool.name === 'request_secret' ? secretOutcome(step.tool.output) : null
    return outcome ? [outcome] : []
  })
  return ended.map(({ added, name }, index) => (
    <p key={index} role="status" className="mb-2.5 flex min-w-0 items-center gap-2 text-[12.5px] text-muted">
      <KeyRound className={`size-3.5 shrink-0 ${added ? 'text-accent' : 'text-faint'}`} aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {added ? 'Secret added: ' : 'Secret request declined: '}
        <span className="font-mono text-[11.5px] text-fg">{name}</span>
      </span>
    </p>
  ))
}
