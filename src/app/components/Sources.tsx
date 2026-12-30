import { ChevronDown, ExternalLink } from 'lucide-react'

import type { WebSource } from '../lib/sources'
import { SiteIcon } from './SiteIcon'

/** The pages behind a web answer, folded into one line until clicked. */
export function Sources({ sources }: { sources: WebSource[] }) {
  if (!sources.length) return null

  return (
    <details className="group mt-3">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-[6px] text-[12.5px] text-muted transition-colors hover:text-fg [&::-webkit-details-marker]:hidden">
        <span className="font-medium">Sources</span>
        <span className="tabular-nums text-faint">{sources.length}</span>
        <ChevronDown className="size-3 transition-transform group-open:rotate-180" />
      </summary>
      <ol className="mt-2 space-y-0.5">
        {sources.map((source, index) => (
          <li key={source.url}>
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="group/link flex min-w-0 items-center gap-2 rounded-[7px] px-1.5 py-1.5 transition-colors hover:bg-surface-2"
            >
              <span className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-surface-2 font-mono text-[10px] font-semibold text-muted">
                {source.number ?? index + 1}
              </span>
              <SiteIcon host={source.host} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] leading-[1.4] text-muted">{source.title}</span>
                <span className="block truncate text-[10.5px] leading-[1.4] text-faint">{source.host}</span>
              </span>
              <ExternalLink className="size-3 shrink-0 text-faint opacity-0 transition-opacity group-hover/link:opacity-100" />
            </a>
          </li>
        ))}
      </ol>
    </details>
  )
}
