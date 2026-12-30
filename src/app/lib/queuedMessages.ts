import { useSyncExternalStore } from 'react'

import type { InputImage } from '../../shared/types'

export type QueuedMessage = {
  id: string
  content: string
  images?: InputImage[]
  approvals?: 'ask'
  /** The new chat it already went out in as the first message, without an answer: once the server has that chat, it has this too. */
  sentIn?: string
}

const LOCAL = 'queued-'
/** A message only this window has so far. The server is asked to keep it under the id inside. */
export const localRow = (): string => `${LOCAL}${crypto.randomUUID()}`
export const isLocalRow = (item: QueuedMessage): boolean => item.id.startsWith(LOCAL)
export const idOnServer = (item: QueuedMessage): string => item.id.slice(LOCAL.length)

/** The server's list, and behind it what it does not have yet. */
export const mergeQueue = (server: QueuedMessage[], here: QueuedMessage[]): QueuedMessage[] => [
  ...server,
  ...here.filter((item) => isLocalRow(item) && !server.some((row) => row.id === idOnServer(item))),
]

const NEW = 'new'
/** The key of a new chat's queue until the server has the chat; `draftId` says which one. */
export const newChatQueue = (draftId: string): string => `${NEW}:${draftId}`
/** What new chats left in an earlier version, which did not say which one. */
export const LEFT_QUEUE = NEW
/** The new chats that have a queue here. */
export const queuedNewChats = (): string[] => [...stored.keys()].filter((key) => key.startsWith(`${NEW}:`)).map((key) => key.slice(NEW.length + 1))

const STORAGE_KEY = 'sircode:queues:v1'

type Saved = {
  queues: Record<string, QueuedMessage[]>
  paused: string[]
}

/**
 * Queues used to live only in this module's memory, so reloading the desktop
 * window (or changing the workspace folder, which reloads it) silently threw
 * them away. localStorage keeps drafts across that reload. Screenshots can be
 * large, so a failed write falls back to keeping the text.
 */
function load(): Saved {
  if (typeof localStorage === 'undefined') return { queues: {}, paused: [] }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { queues: {}, paused: [] }
    const parsed = JSON.parse(raw) as Partial<Saved>
    const queues: Record<string, QueuedMessage[]> = {}
    for (const [key, items] of Object.entries(parsed.queues ?? {})) {
      if (!Array.isArray(items)) continue
      const valid = items.filter(
        (item): item is QueuedMessage =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as QueuedMessage).id === 'string' &&
          typeof (item as QueuedMessage).content === 'string' &&
          ((item as QueuedMessage).images === undefined || Array.isArray((item as QueuedMessage).images)),
      )
      // An earlier version named the rows otherwise.
      if (valid.length) queues[key] = valid.map((item) => (isLocalRow(item) && idOnServer(item).length !== 36 ? { ...item, id: localRow() } : item))
    }
    return { queues, paused: Array.isArray(parsed.paused) ? parsed.paused.filter((key): key is string => typeof key === 'string') : [] }
  } catch {
    return { queues: {}, paused: [] }
  }
}

const saved = load()
const stored = new Map<string, QueuedMessage[]>(Object.entries(saved.queues))
// Chats whose queue waits for a manual resume after a stop or a failure.
const paused = new Set<string>(saved.paused)

function persist() {
  if (typeof localStorage === 'undefined') return
  const body: Saved = { queues: Object.fromEntries(stored), paused: [...paused] }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(body))
  } catch {
    // A screenshot can exhaust the quota. Keep every queued text message and
    // leave the pictures for this run of the app rather than losing the queue.
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          queues: Object.fromEntries([...stored].map(([key, items]) => [key, items.map(({ id, content, approvals, sentIn }) => ({ id, content, approvals, sentIn }))])),
          paused: [...paused],
        } satisfies Saved),
      )
    } catch {
      /* storage unavailable */
    }
  }
}

type Queues = { items: Record<string, QueuedMessage[]>; paused: Record<string, boolean> }
const listeners = new Set<() => void>()
let snapshot: Queues
const take = () => {
  snapshot = { items: Object.fromEntries(stored), paused: Object.fromEntries([...paused].map((key) => [key, true])) }
}
take()
const changed = () => {
  persist()
  take()
  listeners.forEach((listener) => listener())
}

export const onQueues = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** Every chat's queue, also while the chat is not on the screen. */
export const useQueues = (): Queues =>
  useSyncExternalStore(
    onQueues,
    () => snapshot,
    () => snapshot,
  )

export const queueOf = (key: string): QueuedMessage[] => stored.get(key) ?? []

export function changeQueue(key: string, update: (current: QueuedMessage[]) => QueuedMessage[]): void {
  const current = queueOf(key)
  const items = update(current)
  if (items === current) return
  if (items.length) stored.set(key, items)
  else stored.delete(key)
  changed()
}

/** The chats with an address that have a queue here. */
export const queuedChats = (): string[] => [...stored.keys()].filter((key) => key !== NEW && !key.startsWith(`${NEW}:`))

export function pauseQueue(key: string, value: boolean): void {
  if (paused.has(key) === value) return
  if (value) paused.add(key)
  else paused.delete(key)
  changed()
}

/** A new chat's queue goes to the chat it became, behind what waits there. */
export function moveQueue(from: string, to: string): void {
  const items = queueOf(from)
  const held = paused.delete(from)
  if (!items.length) return held ? changed() : undefined
  stored.delete(from)
  stored.set(to, [...queueOf(to), ...items])
  if (held) paused.add(to)
  changed()
}

/** The server has this new chat: its queue goes along, without what turned out to be the first message. */
export function queueArrived(draftId: string, conversationId: string): void {
  changeQueue(newChatQueue(draftId), (current) => (current.some(({ sentIn }) => sentIn === draftId) ? current.filter(({ sentIn }) => sentIn !== draftId) : current))
  moveQueue(newChatQueue(draftId), conversationId)
}
