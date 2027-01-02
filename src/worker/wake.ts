// Replies that start with nobody at the keyboard: a chat woken because its
// background work ended, or a chat another chat started. They go through the
// app's own POST /api/chat, so they are replies like any other.

import type { ChatLaunch } from '../shared/types'
import type { TaskRuntime } from './backgroundTasks'
import type { Env } from './env'
import { ownRequest } from './ownRequest'
import { scopedValue } from './scope'

const ORIGIN = 'http://sircode.internal'
const HEADER = 'x-sircode-internal'

// Made on first use: the runtime has no randomness while a module loads. It
// never leaves this process, so no page can send it, and each account has its
// own, so none can speak for another.
const token = scopedValue(() => crypto.randomUUID() + crypto.randomUUID())

/** Whether a request came from this Worker itself. */
export const isInternal = (headers: Headers): boolean => headers.get(HEADER) === token.get()

const headlessRequest = (body: unknown): Request =>
  ownRequest(ORIGIN, '/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', [HEADER]: token.get() },
    body: JSON.stringify(body),
  })

export const wakeRequest = (conversationId: string, noticeMessageId: string, since?: number): Request => headlessRequest({ conversationId, notice: noticeMessageId, since })

type AppFetch = (request: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>
let appFetch: AppFetch | null = null
/** Set once by index.ts; importing the app here would be a circle. */
export const setAppFetch = (fetcher: AppFetch) => {
  appFetch = fetcher
}

export type HeadlessResult = 'ok' | 'busy' | 'limit' | 'error'
/** 'gone': the row it was for must not start a reply any more. */
export type WakeResult = HeadlessResult | 'gone'

async function run(runtime: TaskRuntime, request: Request): Promise<WakeResult> {
  if (!appFetch) return 'error'
  const ctx = { waitUntil: runtime.waitUntil, passThroughOnException() {} } as unknown as ExecutionContext
  try {
    const response = await appFetch(request, runtime.env, ctx)
    // The reply does not need a reader; it keeps going on its own.
    void response.body?.cancel().catch(() => {})
    if (response.ok) return 'ok'
    if (response.status === 410) return 'gone'
    return response.status === 409 ? 'busy' : response.status === 429 ? 'limit' : 'error'
  } catch (error) {
    console.error('Could not start a reply', error)
    return 'error'
  }
}

/** Starts a reply to a notice that is already saved in the chat, unless a Stop came after `since`. */
export const wake = (runtime: TaskRuntime, conversationId: string, noticeMessageId: string, since?: number): Promise<WakeResult> =>
  run(runtime, wakeRequest(conversationId, noticeMessageId, since))

/** Starts another chat's reply to a task, with the settings its creator chose. */
export const launchChat = async (runtime: TaskRuntime, launch: ChatLaunch): Promise<HeadlessResult> => {
  const result = await run(runtime, headlessRequest(launch))
  return result === 'gone' ? 'error' : result
}
