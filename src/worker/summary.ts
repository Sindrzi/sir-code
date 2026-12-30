// Long conversations do not fit in one request forever. Rather than dropping
// the beginning once the history passes its budget, the oldest messages are
// folded into a running summary that travels with every later reply.
//
// The summary is written by the cheapest model: it is housekeeping, and one
// extra small request every dozen turns is cheaper than losing the thread.

import type { TokenUsage } from '../shared/types'
import { AiError, complete, type ChatMessage, type ModelTarget } from './ai'
import type { Env } from './env'

const INSTRUCTIONS = `You keep the working brief of a conversation between a person and an assistant called Sir Code, which can work with files and tools on the person's computer.

You are given the brief so far (it may be empty) and the next messages to fold in. Each message may include its reasoning and tool calls with their results. Rewrite the brief so that it covers both, in at most 400 words, using these Markdown headings and leaving out an empty section:

## Goal
What the person wants, including the current request and any constraints or preferences that still matter.

## Done
What has actually been done: files read or changed (with paths), commands and their results, tools that ran, and what worked or failed. Keep concrete names, numbers and outputs that later work depends on.

## Known
Facts, decisions and findings established so far, so the assistant does not re-check or contradict them.

## Plan
The current plan and next steps, in order.

## Open
Unanswered questions, blockers and anything uncertain.

Prefer specifics over prose, drop pleasantries, repetition and superseded detail. Keep earlier sections when they are still true; update them instead of starting over. Do not invent work that was not done.`

/** Folds `transcript` into `previous` and returns the new summary. Throws with the reason when the model gave none. */
export async function summarize(env: Env, model: ModelTarget, session: string, previous: string, transcript: string, spent?: (usage: TokenUsage) => Promise<void>): Promise<string> {
  const messages: ChatMessage[] = [
    { role: 'system', content: INSTRUCTIONS },
    {
      role: 'user',
      content: `${previous ? `Summary so far:\n${previous}\n\n` : ''}Next messages to fold in:\n${transcript}`,
    },
  ]
  let text = ''
  // Its own session: this request is not part of the conversation's reply.
  try {
    for await (const piece of complete(env, { model, messages, session: `${session}-summary`, apart: true })) {
      if (piece.kind === 'text') text += piece.text
      else if (piece.kind === 'usage') await spent?.(piece.usage)
    }
  } catch (error) {
    // Cut at its length, it has far more than is kept below.
    if (!(error instanceof AiError && error.code === 'cut_off' && text.trim())) throw error
  }
  const summary = text.replace(/^\s*summary\s*:?\s*/i, '').trim()
  if (!summary) throw new AiError('malformed', 'The model wrote no summary. Try again.')
  return summary.slice(0, 4_000)
}
