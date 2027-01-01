import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { compactLabel, effortLabel } from '../../shared/config'
import type { PlanLimits, UsageAction, UsageContributor, UsagePeriod, UsageReport } from '../../shared/usageTypes'
import { byComputer } from '../lib/platform'
import { api, useModels, useSaveSettings, useSettings } from '../lib/api'
import { cx } from '../lib/cx'
import { costLabel, tokenCount } from '../lib/format'
import { inPhone, noComputer } from '../lib/transport'
import { periodStarts, resetLabel, shareLabel } from '../lib/usageReport'
import { Button, Dialog, Spinner, useToast } from './ui'

/** The plan's limits; null when there is no plan to read. */
export const usePlanLimits = () =>
  useQuery({
    queryKey: ['usage', 'limits'],
    queryFn: () => api<{ limits: PlanLimits }>('/usage/limits').then((body) => body.limits),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  })

type Actions = {
  /** The open chat's model, to know which efforts it takes. */
  model: string
  onContext: (action: 'compact' | 'clear') => void
  onModel: (model: string) => void
  onEffort: (effort: string) => void
}

export function UsageDialog({ open, onClose, chatId, ...actions }: Actions & { open: boolean; onClose: () => void; chatId?: string }) {
  return (
    <Dialog open={open} onClose={onClose} title="Usage" width={620}>
      <Report chatId={chatId} onClose={onClose} {...actions} />
    </Dialog>
  )
}

function Report({ chatId, onClose, ...actions }: Actions & { chatId?: string; onClose: () => void }) {
  const report = useQuery({
    queryKey: ['usage', 'report', chatId ?? null],
    queryFn: () => {
      const { day, week, month } = periodStarts()
      return api<UsageReport>(`/usage/report?${new URLSearchParams({ day: `${day}`, week: `${week}`, month: `${month}`, ...(chatId ? { chat: chatId } : {}) })}`)
    },
    staleTime: 0,
    retry: 1,
  })
  const { data: plan } = usePlanLimits()
  const [period, setPeriod] = useState<'day' | 'week'>('day')
  const data = report.data
  if (!data) {
    return (
      <div className="grid min-h-[200px] place-items-center text-[13px] text-muted">
        {report.isError ? (
          <div className="text-center">
            <p>Could not read your usage.</p>
            <Button size="sm" className="mt-3" onClick={() => void report.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <Spinner />
        )}
      </div>
    )
  }
  const insights = data.insights[period]
  const rows: [string, UsagePeriod][] = [...(data.chat ? [['This chat', data.chat] as [string, UsagePeriod]] : []), ['Today', data.today], ['This week', data.week], ['This month', data.month]]
  const since = new Date(data.countedSince).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

  return (
    <div className="space-y-6 text-[13px]">
      <table className="w-full tabular-nums">
        <thead>
          <tr className="text-right text-[11.5px] text-faint [&_th]:pb-1.5 [&_th]:font-normal">
            <th className="text-left">
              <span className="sr-only">Period</span>
            </th>
            <th>Tokens</th>
            <th>Cached</th>
            <th>Cost</th>
            <th>Replies</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, spent]) => (
            <tr key={label} className="border-t border-line/60 text-right [&_td]:py-1.5">
              <th className="py-1.5 text-left font-medium">{label}</th>
              <td>{tokenCount(spent.tokens)}</td>
              <td className="text-muted">{spent.input > 0 ? shareLabel((spent.cached / spent.input) * 100) : '–'}</td>
              <td title={spent.unpriced && spent.cost > 0 ? 'Some of it ran on models without a known price' : undefined}>
                {spent.cost > 0 ? `${costLabel(spent.cost)}${spent.unpriced ? '+' : ''}` : '–'}
              </td>
              <td className="text-muted">{spent.replies.toLocaleString('en-US')}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {plan && (
        <section>
          <h3 className="mb-2.5 text-[13.5px] font-medium">{plan.plan} limits</h3>
          <ul className="space-y-3">
            {plan.limits.map((limit) => (
              <li key={limit.id}>
                <div className="flex items-baseline justify-between gap-3">
                  <span>
                    {limit.label}
                    {limit.resetsAt && <span className="text-[12px] text-faint"> · {resetLabel(limit.resetsAt)}</span>}
                  </span>
                  <span className={cx('shrink-0 tabular-nums', limit.percent >= 80 ? 'text-warning' : 'text-muted')}>{shareLabel(limit.percent)} used</span>
                </div>
                <Bar percent={limit.percent} label={limit.label} warn={limit.percent >= 80} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h3 className="text-[13.5px] font-medium">What uses the most</h3>
          <div className="flex rounded-control bg-surface-2 p-0.5" role="group" aria-label="Period">
            {(['day', 'week'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={period === value}
                onClick={() => setPeriod(value)}
                className={cx('h-7 rounded-[8px] px-2.5 text-[12px] transition-colors', period === value ? 'bg-surface font-medium text-fg shadow-control' : 'text-muted hover:text-fg')}
              >
                {value === 'day' ? 'Last 24 hours' : 'Last 7 days'}
              </button>
            ))}
          </div>
        </div>
        {insights.contributors.length ? (
          <>
            <p className="mt-1.5 text-[12px] leading-snug text-muted">One reply can count in several rows, so the shares overlap and do not add up to 100%.</p>
            <ul className="mt-2 divide-y divide-line/60">
              {insights.contributors.map((item) => (
                <Contributor key={`${period} ${item.id}`} item={item} onClose={onClose} {...actions} />
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-3 rounded-control bg-surface-2 px-3.5 py-3 text-muted">
            {(period === 'day' ? data.today : data.week).tokens > 0 ? 'Nothing stands out in this period.' : `Nothing counted in the last ${period === 'day' ? '24 hours' : '7 days'} yet.`}
          </p>
        )}
      </section>

      <p className="border-t border-line/60 pt-3 text-[11.5px] leading-relaxed text-faint">
        {insights.basis === 'cost'
          ? 'Shares are of the estimated cost at published prices; your plan may weigh models differently. '
          : 'Shares are of the tokens used, with a cached token counted as a tenth of a new one, because not every model here has a known price. '}
        Counted {inPhone() ? 'on this phone' : noComputer() ? 'in the cloud' : 'on this computer'} since {since}, subagents included. Earlier replies were not measured reliably and are left out, and so are deleted chats.
        {insights.partial && ' Only the newest 3,000 replies were looked at.'}
      </p>
    </div>
  )
}

function Bar({ percent, label, warn }: { percent: number; label: string; warn?: boolean }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-raised">
      <div className={cx('h-full rounded-full', warn ? 'bg-warning' : 'bg-accent')} style={{ width: `${Math.max(percent > 0 ? 1 : 0, percent)}%` }} />
    </div>
  )
}

function Contributor({ item, onClose, model, onContext, onModel, onEffort }: Actions & { item: UsageContributor; onClose: () => void }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const toast = useToast()
  const save = useSaveSettings()
  const { data: settings } = useSettings()
  const efforts = useModels().data?.items.find((entry) => entry.id === model)?.efforts ?? []
  const [done, setDone] = useState(false)
  const [asking, setAsking] = useState(false)
  const { action, estimate } = item

  const saveSetting = async (input: Parameters<typeof save.mutateAsync>[0]) => {
    try {
      await save.mutateAsync(input)
      setDone(true)
      void client.invalidateQueries({ queryKey: ['conversation'] })
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not save this setting', 'danger')
    }
  }
  const apply = (action: UsageAction) => {
    if (action.kind === 'autocompact') void saveSetting({ compactTokens: action.tokens })
    else if (action.kind === 'unpin') void saveSetting({ pinnedTools: (settings?.pinnedTools ?? []).filter((id) => !action.categories.includes(id)) })
    else if (action.kind === 'model') {
      onModel(action.model)
      setDone(true)
    } else if (action.kind === 'effort') {
      onEffort(action.effort)
      setDone(true)
    } else if (action.kind === 'clear' && !asking) setAsking(true)
    else {
      onClose()
      if (action.kind === 'open-chat') navigate(`/c/${action.id}`)
      else onContext(action.kind)
    }
  }
  // A model without this effort, or settings still loading, has nothing to click.
  const possible = action && !(byComputer() && (action.kind === 'autocompact' || action.kind === 'unpin')) && !(action.kind === 'effort' && !efforts.includes(action.effort)) && !(action.kind === 'unpin' && !settings)

  return (
    <li className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-3 py-3.5">
      <span className="text-[17px] font-semibold leading-6 tabular-nums">{shareLabel(item.percent)}</span>
      <div className="min-w-0">
        <p className="font-medium leading-6 [overflow-wrap:anywhere]">{item.label}</p>
        <p className="leading-snug text-muted [overflow-wrap:anywhere]">{item.detail}</p>
        <p className="mt-1.5 leading-snug [overflow-wrap:anywhere]">{item.tip}</p>
        {estimate && estimate.percent >= 1 && (
          <p className="mt-1 text-[12px] leading-snug text-muted">
            Estimated saving: {shareLabel(estimate.percent)} of this period. {estimate.how}
          </p>
        )}
        {possible && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {done ? (
              <span role="status" className="inline-flex h-8 items-center gap-1.5 text-[13px] text-muted">
                <Check className="size-3.5" /> {DONE[action.kind]}
              </span>
            ) : asking ? (
              <>
                <span className="text-muted">Leave everything said so far out of this chat’s context?</span>
                <Button size="sm" variant="danger" onClick={() => apply(action)}>
                  Clear
                </Button>
                <Button size="sm" onClick={() => setAsking(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button size="sm" className="max-w-full" loading={save.isPending} onClick={() => apply(action)}>
                <span className="truncate">{actionLabel(action)}</span>
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  )
}

const DONE: Record<UsageAction['kind'], string> = {
  autocompact: 'Saved for every chat',
  unpin: 'Unpinned',
  model: 'Switched',
  effort: 'Switched for this model',
  compact: '',
  clear: '',
  'open-chat': '',
}

function actionLabel(action: UsageAction): string {
  switch (action.kind) {
    case 'autocompact':
      return `Set autocompact to ${compactLabel(action.tokens)}`
    case 'compact':
      return 'Compact this chat'
    case 'clear':
      return 'Clear this chat…'
    case 'model':
      return `Switch to ${action.name}`
    case 'effort':
      return `Use ${effortLabel(action.effort)} effort`
    case 'unpin':
      return `Unpin ${action.names.length === 1 ? action.names[0] : `${action.names.length} categories`}`
    case 'open-chat':
      return `Open “${action.title}”`
  }
}
