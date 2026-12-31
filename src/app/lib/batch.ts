// Calls the model made in one go are shown as one step of the work.

import type { ActivityStep } from '../../shared/types'

export type ToolStep = Extract<ActivityStep, { kind: 'tool' }>
export type BatchStep = { kind: 'batch'; id: string; size: number; steps: ToolStep[] }

export function groupSteps(steps: ActivityStep[]): (ActivityStep | BatchStep)[] {
  const grouped: (ActivityStep | BatchStep)[] = []
  for (const step of steps) {
    const batch = step.kind === 'tool' ? step.tool.batch : undefined
    if (step.kind !== 'tool' || !batch) {
      grouped.push(step)
      continue
    }
    const last = grouped[grouped.length - 1]
    if (last?.kind === 'batch' && last.id === batch) last.steps.push(step)
    else grouped.push({ kind: 'batch', id: batch, size: step.tool.batchSize ?? 1, steps: [step] })
  }
  return grouped
}
