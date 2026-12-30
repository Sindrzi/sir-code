import { Check, Copy, Download, ListChecks } from 'lucide-react'
import { useCallback, useState } from 'react'
import { createPortal } from 'react-dom'

import { parsePlan } from '../../shared/plan'
import type { ToolCall } from '../../shared/types'
import { downloadMarkdown } from '../lib/exportChat'
import { Markdown } from './Markdown'
import { Button, Dialog, useToast } from './ui'

/** A plan to read, copy or keep as a Markdown file. */
export function PlanReader({ title, plan, open, onClose }: { title: string; plan: string; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const save = useSavePlan(title, plan)
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plan)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast('Could not copy the plan.', 'danger')
    }
  }
  // Outside the message: a chat's own layers would otherwise clip or cover it.
  return createPortal(
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description="Plan · kept in this chat"
      width={760}
      footer={
        <>
          <Button onClick={() => void copy()}>
            {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button onClick={() => void save()}>
            <Download /> Download .md
          </Button>
        </>
      }
    >
      <Markdown className="prose-chat">{plan}</Markdown>
    </Dialog>,
    document.body,
  )
}

/** Saves the plan as a file and says so when that fails, as it can on a phone. */
function useSavePlan(title: string, plan: string) {
  const toast = useToast()
  return () => downloadMarkdown(title, plan).catch((error) => toast(error instanceof Error ? error.message : 'Could not save the plan', 'danger'))
}

/** A plan as a file of this chat: its name, and the whole text one click away. */
export function PlanAttachment({ title, plan }: { title: string; plan: string }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const save = useSavePlan(title, plan)
  return (
    <div className="flex max-w-[540px] items-center gap-1 rounded-tile border border-line bg-surface pr-1.5">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open the plan: ${title}`}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-tile px-3 py-2.5 text-left transition-colors hover:bg-surface-2"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-tile bg-surface-2 text-muted">
          <ListChecks className="size-4" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium text-fg">{title}</span>
          <span className="block text-[11.5px] text-faint">Plan · Markdown</span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => void save()}
        aria-label="Download the plan as Markdown"
        title="Download .md"
        className="grid size-8 shrink-0 place-items-center rounded-[8px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
      >
        <Download className="size-3.5" />
      </button>
      <PlanReader title={title} plan={plan} open={open} onClose={close} />
    </div>
  )
}

/** The present_plan step in the timeline: the plan, and what the person decided. */
export function PlanCall({ tool }: { tool: ToolCall }) {
  const plan = parsePlan(tool.input)
  if (!plan) return <p className="px-0.5 text-[12px] text-faint">No plan arrived.</p>
  return (
    <>
      <PlanAttachment {...plan} />
      {tool.output && <p className="whitespace-pre-wrap px-0.5 text-[11.5px] leading-relaxed text-faint">{tool.output}</p>}
    </>
  )
}

/** The newest plan a reply presented, shown under it like any attached file. */
export function ReplyPlan({ tools }: { tools: ToolCall[] }) {
  const call = tools.findLast((tool) => tool.name === 'present_plan')
  const plan = call ? parsePlan(call.input) : null
  return plan ? (
    <div className="mt-2.5">
      <PlanAttachment {...plan} />
    </div>
  ) : null
}
