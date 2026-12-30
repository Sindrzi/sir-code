import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/** A section heading, so settings read as one system. The icon stays in the menu, not here. */
export function SettingsIntro({
  title,
  description,
  action,
}: {
  Icon?: LucideIcon
  title: string
  description: ReactNode
  action?: ReactNode
}) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      <p className="mt-2 max-w-[620px] text-[13px] leading-relaxed text-faint">{description}</p>
    </div>
  )
}
