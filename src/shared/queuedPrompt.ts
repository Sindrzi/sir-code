// What a queued prompt is sent with. It stands in the prompt itself, one line
// each at the very top, so the person and the agent read and edit the same text:
//
//   /model glm-5.3
//   /effort high
//   /mode ask
//   The prompt.
//
// The lines are taken off when it is sent. What is left out is the chat's own,
// except that a model without an effort thinks at its default.

import { DEFAULT_EFFORT, effortNamed, isEffortLevel, type ApprovalMode } from './config'
import { modeCommand } from './commands'

export type PromptSettings = {
  model?: string
  /** A level, or DEFAULT_EFFORT. As it was written when it is neither. */
  effort?: string
  mode?: ApprovalMode
}

export type SplitPrompt = PromptSettings & {
  text: string
  /** A mode nobody knows, as it was written. */
  badMode?: string
}

const LINE = /^[ \t]*\/(model|effort|mode)[ \t]+(\S.*?)[ \t]*$/i

/** Takes the settings off the top of a prompt. A line said a second time belongs to the text. */
export function splitPrompt(content: string): SplitPrompt {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const found: { model?: string; effort?: string; mode?: string } = {}
  let at = 0
  for (; at < lines.length; at++) {
    if (!lines[at].trim()) continue
    const match = LINE.exec(lines[at])
    const name = match?.[1].toLowerCase() as 'model' | 'effort' | 'mode' | undefined
    if (!match || !name || found[name] !== undefined) break
    found[name] = match[2]
  }
  const mode = found.mode === undefined ? null : modeCommand('mode', found.mode)
  const known = mode && 'mode' in mode && !mode.text ? mode.mode : undefined
  return {
    ...(found.model === undefined ? {} : { model: found.model }),
    ...(found.effort === undefined ? {} : { effort: effortNamed(found.effort) }),
    ...(known ? { mode: known } : {}),
    ...(found.mode !== undefined && !known ? { badMode: found.mode } : {}),
    text: lines.slice(at).join('\n').trim(),
  }
}

const MODE_WORD: Record<ApprovalMode, string> = { all: 'auto', auto: 'guarded', ask: 'ask', plan: 'plan' }
export const modeWord = (mode: ApprovalMode): string => MODE_WORD[mode]

/** Puts them back on top. A model's default effort goes without saying. */
export function joinPrompt({ model, effort, mode }: PromptSettings, text: string): string {
  return [
    ...(model ? [`/model ${model}`] : []),
    ...(effort && !(model && effort === DEFAULT_EFFORT) ? [`/effort ${effort === 'none' ? 'off' : effort}`] : []),
    ...(mode ? [`/mode ${modeWord(mode)}`] : []),
    text,
  ].join('\n')
}

/** The model and effort a prompt goes with, in a chat that has these. */
export const settingsFor = (prompt: PromptSettings, chat: { model: string; effort: string }): { model: string; effort: string } => ({
  model: prompt.model ?? chat.model,
  effort: prompt.effort ?? (prompt.model === undefined ? chat.effort : DEFAULT_EFFORT),
})

export const isPromptEffort = (value: string): boolean => value === DEFAULT_EFFORT || isEffortLevel(value)

const FREEDOM: ApprovalMode[] = ['plan', 'ask', 'auto', 'all']
/** The one of two modes that asks more. */
export const stricterMode = (one: ApprovalMode, other: ApprovalMode): ApprovalMode => (FREEDOM.indexOf(one) < FREEDOM.indexOf(other) ? one : other)
