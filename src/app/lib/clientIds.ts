// The app names each message before it leaves. When the answer is lost on the
// way, nobody knows whether the message arrived: sent again under the same
// name, as a message, a direction or into the queue, it cannot be added twice.

import type { Message } from '../../shared/types'
import { ApiError } from './api'
import { isKept, keepForReload, readKeptList } from './keptForReload'
import { reconnected } from './transport'

type Unsure = { key: string; at: number; content: string; onItsWay: boolean }
/** By id: the same words can be on their way twice, as two messages. */
const unsure = new Map<string, Unsure>()
const KEPT = 10 * 60_000
const STORED = 'sircode:unsure:v1'
// Nobody waits for an answer to what was on its way when the page was loaded again.
for (const item of readKeptList(STORED)) {
  const [id, entry] = Array.isArray(item) ? (item as unknown[]) : []
  if (typeof id !== 'string' || !isKept(entry)) continue
  const { key, at, content } = entry
  if (typeof key === 'string' && typeof content === 'string' && typeof at === 'number' && Date.now() - at < KEPT) unsure.set(id, { key, at, content, onItsWay: false })
}
const keep = () => keepForReload(STORED, [...unsure])

/** `kind` tells the same words sent another way apart, such as "/btw". */
const keyOf = (conversationId: string | undefined, content: string, kind = '') => `${conversationId ?? ''}\n${kind}\n${content.trim()}`

/** The name for this message: the earlier one when the same words went out and nobody answered. */
export function clientIdFor(conversationId: string | undefined, content: string, kind?: string): string {
  const key = keyOf(conversationId, content, kind)
  const before = [...unsure].find(([, entry]) => entry.key === key && !entry.onItsWay && Date.now() - entry.at < KEPT)
  const id = before?.[0] ?? crypto.randomUUID()
  unsure.set(id, { key, at: Date.now(), content: content.trim(), onItsWay: true })
  keep()
  return id
}

/** It arrived: the same words from now on are a new message. */
export function settleClientId(id: string): void {
  if (unsure.delete(id)) keep()
}

/** Nobody asks about the messages of these chats any more. */
export function forgetClientIds(of: (chat: string) => boolean): void {
  for (const [id, { key }] of unsure) if (of(key.slice(0, key.indexOf('\n')))) unsure.delete(id)
  keep()
}

/** Nobody tries any more. The words go back to the person and keep their name. */
export function giveUpClientId(id: string): void {
  const entry = unsure.get(id)
  if (entry) entry.onItsWay = false
}

/** The words that were given up on and turn out to be among `messages`. Each is told once. */
export function arrived(messages: Pick<Message, 'clientId'>[]): string[] {
  const ids = new Set(messages.map((message) => message.clientId))
  const found = [...unsure].flatMap(([id, entry]) => (!entry.onItsWay && ids.has(id) && unsure.delete(id) ? [entry.content] : []))
  if (found.length) keep()
  return found
}

/** How long a message waits for the connection before it goes back to the person. */
const SEND_WAIT = 30_000

/** Asks again when the connection was lost before an answer. Only for what is safe to ask twice. */
export async function untilAnswered<T>(ask: () => Promise<T>, { over = () => false, signals = [] }: { over?: () => boolean; signals?: AbortSignal[] } = {}): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await ask()
    } catch (error) {
      if (error instanceof ApiError || over() || tries === 3 || !(await reconnected(AbortSignal.any([...signals, AbortSignal.timeout(SEND_WAIT)])))) throw error
    }
  }
}

/** Sends words under one name until there is an answer. */
export async function underOneId<T>(conversationId: string, content: string, ask: (id: string) => Promise<T>): Promise<T> {
  const id = clientIdFor(conversationId, content)
  try {
    const answer = await untilAnswered(() => ask(id))
    settleClientId(id)
    return answer
  } catch (error) {
    giveUpClientId(id)
    throw error
  }
}
