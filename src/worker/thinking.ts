// How a request says how to think. Every provider spells it its own way, and
// this is the one place that writes it, whichever way the model is reached.
// Another setting of a request, such as a speed, belongs beside applyThinking.
//
// The spellings are those of OpenCode's own client (packages/core/src/variant.ts
// in github.com/anomalyco/opencode at 3a4eb9a) and Together's documentation.

import type { MessageCreateParamsStreaming } from '@anthropic-ai/sdk/resources/messages'

import type { EffortLevel } from '../shared/config'
import type { ModelTarget } from './ai'
import { levelsOf, type Capabilities, type Thinking } from './modelCatalog'

/** The kind of endpoint a request goes to. */
export type Endpoint = 'chat' | 'responses' | 'messages'

/**
 * Where a request goes. Chat completions reach every model but two kinds. The
 * thinking models of OpenAI take tools on its Responses API only ("Starting with
 * GPT-5.4, Chat Completions does not support tool calling with reasoning_effort
 * values other than none", and none at all with GPT-6 Astra:
 * developers.openai.com/api/docs/guides/migrate-to-responses and /reasoning); a
 * proxy in its place may have chat completions alone. And a model that only
 * speaks the Messages API is told there not to think, because chat completions
 * have no common word for that. The levels of such a model go the usual way.
 */
export function endpointOf(target: ModelTarget, capabilities: Capabilities | undefined, level: EffortLevel | undefined): Endpoint {
  if (target.kind === 'chatgpt') return 'responses'
  if (target.provider === 'openai' && isOpenAI(target.baseUrl) && (level || levelsOf(capabilities?.thinking).length)) return 'responses'
  if (level === 'none' && capabilities?.thinking?.off === 'toggle' && ownAddress(target, capabilities.messagesUrl)) return 'messages'
  return 'chat'
}

function isOpenAI(url: string): boolean {
  try {
    return new URL(url).hostname === 'api.openai.com'
  } catch {
    return false
  }
}

/** The key goes only to the host it was given for, whatever a model list names. */
function ownAddress(target: ModelTarget, url: string | undefined): boolean {
  try {
    return Boolean(url) && new URL(url!).origin === new URL(target.baseUrl).origin
  } catch {
    return false
  }
}

/**
 * The same for a Claude model with an API key. Where it can think it is asked
 * to, because some do not by themselves, and to sum up its thoughts, because
 * most leave them empty. That summary also has the notes between two tools. Off
 * stands alone: `between_tools` takes nothing beside it.
 */
export function claudeThinking(thinking: Thinking | undefined, level: EffortLevel | undefined): Pick<MessageCreateParamsStreaming, 'thinking' | 'output_config'> {
  if (level === 'none') return thinking?.off === 'between_tools' ? { thinking: { type: 'between_tools' } } : thinking?.off === 'toggle' ? { thinking: { type: 'disabled' } } : {}
  return {
    ...(thinking?.adaptive ? { thinking: { type: 'adaptive', display: 'summarized' } } : {}),
    ...(level && level !== 'minimal' ? { output_config: { effort: level } } : {}),
  }
}

/** Writes a level into a request; without one the model decides. */
export function applyThinking(body: Record<string, unknown>, target: ModelTarget, thinking: Thinking | undefined, level: EffortLevel | undefined, endpoint: Endpoint = 'chat'): void {
  if (!level) return
  const switchOff = level === 'none' && thinking?.off === 'toggle'
  if (endpoint === 'messages') {
    if (switchOff) body.thinking = { type: 'disabled' }
  } else if (endpoint === 'responses') {
    // OpenAI shows no thinking unless asked for the summary of it.
    body.reasoning = { effort: level, ...(level !== 'none' && target.kind !== 'chatgpt' ? { summary: 'auto' } : {}) }
  } else if (target.provider === 'openrouter') {
    body.reasoning = switchOff ? { enabled: false } : { effort: level }
  } else if (target.provider === 'together' && switchOff) {
    body.reasoning = { enabled: false }
  } else if (target.provider === 'deepseek') {
    body.thinking = { type: level === 'none' ? 'disabled' : 'enabled' }
    if (level !== 'none') body.reasoning_effort = level
  } else if (switchOff) {
    body.thinking = { type: 'disabled' }
  } else {
    body.reasoning_effort = level
  }
}
