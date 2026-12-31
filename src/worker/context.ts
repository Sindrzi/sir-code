// What the model sees of earlier work.
//
// The answer text is stored apart from the reasoning and the tool calls that
// produced it. The newest messages are sent back with that work attached, so
// the model can pick up a task without being told what it already did; older
// messages travel as text and are folded into the summary.

import { parsePlan } from '../shared/plan'
import type { ActivityStep, Message, ToolCall } from '../shared/types'

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value)
const oneLine = (value: string, max: number) => clip(value.replace(/\s+/g, ' ').trim(), max)

type TraceLimits = { thought: number; input: number; output: number; total: number }

const FULL: TraceLimits = { thought: 800, input: 300, output: 600, total: 3_500 }
const BRIEF: TraceLimits = { thought: 400, input: 200, output: 400, total: 1_500 }

const describeCall = (call: ToolCall, limits: TraceLimits): string => {
  let input = ''
  try {
    input = call.input === undefined ? '' : clip(JSON.stringify(call.input), limits.input)
  } catch {
    input = ''
  }
  const result = call.error ? ` -> error: ${clip(String(call.error), limits.output)}` : call.output ? ` -> ${clip(String(call.output), limits.output)}` : ''
  return `- ${call.name} (${call.status})${input ? ` ${input}` : ''}${result}`
}

/** The thinking and tool work behind one saved reply, as plain text. */
export function workTrace(message: Message, limits: TraceLimits = FULL): string {
  const thoughts = (message.reasoning ?? []).map((text) => text.trim()).filter(Boolean)
  const steps: ActivityStep[] = message.activity ?? []
  const notes = steps.filter((step): step is Extract<ActivityStep, { kind: 'note' }> => step.kind === 'note' && !step.notice).map((step) => step.text.trim()).filter(Boolean)
  const fromSteps = steps.filter((step): step is Extract<ActivityStep, { kind: 'tool' }> => step.kind === 'tool').map((step) => step.tool)
  const calls = fromSteps.length ? fromSteps : (message.tools ?? [])
  if (!thoughts.length && !notes.length && !calls.length) return ''

  const lines: string[] = []
  if (thoughts.length) {
    lines.push('Thinking:')
    for (const thought of thoughts) lines.push(oneLine(thought, limits.thought))
  }
  if (notes.length) {
    lines.push('Notes:')
    for (const note of notes) lines.push(oneLine(note, limits.thought))
  }
  if (calls.length) {
    lines.push('Tool calls:')
    for (const call of calls) lines.push(describeCall(call, limits))
  }
  return clip(lines.join('\n'), limits.total)
}

/** The last plan a reply presented, whole: "now do it" may come in a later message. */
function presentedPlan(message: Message): string {
  const steps = (message.activity ?? []).flatMap((step) => (step.kind === 'tool' ? [step.tool] : []))
  const call = (steps.length ? steps : (message.tools ?? [])).findLast((tool) => tool.name === 'present_plan')
  const plan = call && parsePlan(call.input)
  return plan ? `\n\n<presented_plan title=${JSON.stringify(plan.title)}>\n${clip(plan.plan, 16_000)}\n</presented_plan>` : ''
}

const UNFINISHED = '[You had not finished this when the next message arrived. The person has read it: it stays in the chat as it is.]'

/** One message as it is sent to the model, with its work attached when asked. */
export function messageForModel(message: Message, withWork = true): string {
  const trace = withWork ? workTrace(message) : ''
  if (!trace) return message.unfinished ? `${message.content}\n\n${UNFINISHED}` : message.content
  const answer = message.content.trim() || '(no answer text in this reply)'
  return `${answer}\n\n<work_trace>\n${trace}\n</work_trace>${presentedPlan(message)}`
}

/** One line for the summary prompt: the answer plus a brief account of the work. */
export function summaryLine(message: Message): string {
  const role = message.role === 'user' ? 'User' : 'Assistant'
  const trace = workTrace(message, BRIEF)
  const content = (message.unfinished ? '(not finished) ' : '') + oneLine(message.content, 1_200) || (trace ? '(no answer text yet)' : '')
  if (!trace) return `${role}: ${content}`
  return `${role}: ${content} | ${trace.replace(/\n+/g, ' ')}`
}

/** Whether a message carries any work worth sending or summarising. */
export function hasWork(message: Message): boolean {
  return Boolean(message.activity?.length || message.reasoning?.length || message.tools?.length)
}