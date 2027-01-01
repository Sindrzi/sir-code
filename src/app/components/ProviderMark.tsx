import { Link2, MessageSquare, Server, SquareTerminal } from 'lucide-react'

import { cx } from '../lib/cx'
import type { ModelProviderKind } from '../lib/modelGroups'

const ICONS = { builtin: Server, chatgpt: MessageSquare, claude: SquareTerminal, connection: Link2 } as const

export function ProviderMark({ kind, large, className }: { kind: ModelProviderKind; large?: boolean; className?: string }) {
  const Icon = ICONS[kind]
  return (
    <span
      className={cx(
        'grid shrink-0 place-items-center rounded-tile bg-surface-2 text-muted',
        large ? 'size-9' : 'size-8',
        className,
      )}
      aria-hidden
    >
      <Icon className={large ? 'size-4' : 'size-3.5'} />
    </span>
  )
}
