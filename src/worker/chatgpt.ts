// The rules of a ChatGPT account at OpenAI's API: how its list of models is
// read, what a request may hold and what its errors mean. They are those of
// developers.openai.com/siwc/token-sharing-open-source (models-and-inference,
// errors-and-recovery and preview-limitations) as of 24 December 2026.

import type { ChatGptModel } from '../shared/types'
import type { ChatMessage } from './ai'
import { readModelList } from './modelCatalog'
import { AiError, contextFull, isTooLong } from './modelStream'
import { shownReason, type Asked } from './providerReason'
import { responsesBody, type ResponsesError } from './responsesApi'
import type { ToolDef } from './tools'

const MAX_MODELS = 1_000

/** Without line breaks, control characters and those that hide or turn text around. */
const plain = (text: string) => text.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()

/** Ids and names as others wrote them. The agent reads them too, so they stay short and on one line, and an id that is not is no id. */
function modelOf(id: unknown, name: unknown): ChatGptModel[] {
  if (typeof id !== 'string' || !id || id.length > 200 || plain(id) !== id) return []
  const said = typeof name === 'string' ? plain(name).slice(0, 80) : ''
  return [{ id, ...(said ? { name: said } : {}) }]
}
/** Each model once, where it is first named. */
function unique(models: ChatGptModel[]): ChatGptModel[] {
  const first = new Map<string, ChatGptModel>()
  for (const model of models) if (!first.has(model.id)) first.set(model.id, model)
  return [...first.values()].slice(0, MAX_MODELS)
}

/** The models an account may choose, in OpenAI's order, or null for what is no list. The older shape, `data`, names ids only. */
export function readChatgptModels(body: unknown): ChatGptModel[] | null {
  const { models, data } = (body ?? {}) as { models?: unknown; data?: unknown }
  if (Array.isArray(models)) return unique(models.filter((entry) => entry?.visibility === 'list').flatMap((entry) => modelOf(entry.slug, entry.display_name)))
  return Array.isArray(data) ? unique([...readModelList({ data }).keys()].flatMap((id) => modelOf(id, ''))) : null
}

/** A list as it is saved; null for none. The bare `[]` of earlier versions meant that none was read. */
export const savedChatgptModels = (models: ChatGptModel[] | null): string => (models?.length ? JSON.stringify(models) : models ? '{"read":[]}' : '[]')

/** The saved list, or null while none was read. Earlier versions saved the ids alone. */
export function storedChatgptModels(value: string): ChatGptModel[] | null {
  try {
    const list = JSON.parse(value || '[]') as unknown
    if (!Array.isArray(list)) return list ? [] : null
    return list.length ? unique(list.flatMap((entry) => (typeof entry === 'string' ? modelOf(entry, '') : modelOf(entry?.id, entry?.name)))) : null
  } catch {
    return null
  }
}

/** A request as a ChatGPT account may send it: streamed, not kept, and with nothing it refuses. */
export const chatgptBody = (model: string, messages: ChatMessage[], tools: ToolDef[] | undefined): Record<string, unknown> => ({
  ...responsesBody(model, messages, tools, true),
  store: false,
})

const SHARING = 'subscription_sharing_'
/** The app's own code for OpenAI not offering a model to this account. */
export const MODEL_REFUSED = 'model_refused'
export const SIGN_IN_ENDED = 'The ChatGPT sign-in has expired. Sign in again in Settings.'

/** What an error of OpenAI means here. `status` is 0 for one that came in the middle of a reply. */
export function chatgptError(status: number, error: ResponsesError, asked?: Asked): AiError {
  // The API's word is not the app's type: a code may come as a number.
  const [code, message, param] = [error.code, error.message, error.param].map((value: unknown) => (typeof value === 'string' ? value : undefined))
  const detail = shownReason(message, asked)
  switch (code?.startsWith(SHARING) ? code.slice(SHARING.length) : '') {
    case 'usage_limit_exceeded':
      return new AiError('plan_limit', 'You have used what your ChatGPT plan allows for now. See https://chatgpt.com/settings/usage, or choose another model.', 429)
    case 'usage_unavailable':
    case 'user_unavailable':
      return new AiError('unavailable', 'OpenAI cannot check your ChatGPT plan right now. Try again in a moment.', 503)
    case 'user_not_eligible':
      return new AiError('not_eligible', 'OpenAI does not let this ChatGPT account use its plan in other apps. Signing in again will not change that. Choose another model, or connect an API key in Settings → AI providers.', 403)
    case 'invalid_user':
      return new AiError('invalid_key', SIGN_IN_ENDED, 401)
    case 'unsupported_capability':
      // Only a refused level or speed is worth another request, without it.
      return new AiError(param?.startsWith('reasoning') || param === 'service_tier' ? 'refused' : 'unsupported', `A ChatGPT plan does not take this part of the request: ${shownReason(param, asked) || detail || 'not named'}.`, 400)
  }
  if ((!status || status === 400 || status === 413 || status === 422) && isTooLong(code, message)) return contextFull('this model', detail)
  if (/is not supported when using codex/i.test(message ?? '')) return new AiError(MODEL_REFUSED, detail, 400)
  if (!status) return new AiError('unavailable', detail || 'The model stopped unexpectedly.', 502)
  if (status === 401) return new AiError('invalid_key', SIGN_IN_ENDED, 401)
  if (status === 403) return new AiError('not_eligible', `OpenAI refused this ChatGPT account${detail ? `: ${detail}` : '.'}`, 403)
  if (status === 404) return new AiError('model_unavailable', 'This model is not available right now. Try another.', 503)
  if (status === 429) return new AiError('busy', 'The model is busy. Try again in a moment.', 429)
  if (status === 400 || status === 422) return new AiError('refused', detail ? `The request was refused: ${detail}` : 'The request was refused.', 400)
  return new AiError('unavailable', 'The model is unavailable right now. Try again shortly.', 503)
}

/** Reads a refusal; those before a reply may carry only `{"detail": "…"}`. */
export async function chatgptFailure(response: Response, asked?: Asked): Promise<AiError> {
  const body = (await response.json().catch(() => null)) as { error?: ResponsesError; detail?: unknown } | null
  return chatgptError(response.status, body?.error ?? { message: typeof body?.detail === 'string' ? body.detail : '' }, asked)
}
