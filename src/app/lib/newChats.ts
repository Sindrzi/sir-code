// New chats: from the empty screen until the server has the chat under an
// address of its own. Each has an id from the start, the `draftId`. What it
// holds belongs to it alone, so several can wait for the server while the
// person already writes in the next one.
//
// There is always exactly one that was not sent yet. Every way to a new chat
// opens that one; sending it makes the next.

import { useMemo, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router'

import { titleFrom } from '../../shared/title'
import { isApprovalMode, isCostLimit, isModelMode, type ApprovalMode, type ModelMode } from '../../shared/config'
import type { ChatKind, Conversation } from '../../shared/types'
import { useConversations } from './api'
import { readChatKind, writeChatKind } from './chatKind'
import { forgetClientIds } from './clientIds'
import { isKept, keepForReload, onForgetChats, readKept, type Kept } from './keptForReload'
import { changeQueue, LEFT_QUEUE, moveQueue, newChatQueue, onQueues, pauseQueue, queueArrived, queuedChats, queuedNewChats, queueOf } from './queuedMessages'
import { dropWords, dropWordsOf, onWords, returnWords, setWords, takeWords, wordsFor } from './returnedWords'

/** What was chosen beside the message box: the mode, and the effort of each model. */
export type Choices = { approvals: ApprovalMode; efforts: Record<string, string>; /** Fast or persistent, for the chat's model. */ modelMode?: ModelMode | ''; costLimit?: number }

export type NewChat = {
  id: string
  /** Ids it had before the page was loaded again; places in the history may still name them. */
  was: string[]
  projectId: string | null
  /** The folder picked for it; null means the project's folder, or the whole computer. */
  folder: string | null
  /** Chat or Code; fixed once it is sent. */
  kind: ChatKind
  state: 'unsent' | 'sending' | 'failed' | 'named'
  /** Its address, once it has one. */
  conversationId: string | null
  title: string
  /** Its first message, until the server has it. */
  content: string
  model: string
  /** Its own from the moment it is sent. Until then the last choices count, wherever they were made. */
  choices: Choices | null
  sentAt: number
}

/** A chat in the list that has no address yet. */
export type WaitingChat = Conversation & { waiting: 'sending' | 'failed' }

const chats = new Map<string, NewChat>()
const create = (id: string = crypto.randomUUID()): NewChat => {
  const chat: NewChat = { id, was: [], projectId: null, folder: null, kind: readChatKind(), state: 'unsent', conversationId: null, title: '', content: '', model: '', choices: null, sentAt: 0 }
  chats.set(id, chat)
  return chat
}
const STORED = 'sircode:new-chats:v1'
const string = (value: unknown) => (typeof value === 'string' ? value : '')
const chosen = (value: unknown): Choices | null => {
  if (!isKept(value) || !isApprovalMode(value.approvals)) return null
  const efforts = Object.entries(isKept(value.efforts) ? value.efforts : {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return { approvals: value.approvals, efforts: Object.fromEntries(efforts), ...(isModelMode(value.modelMode) ? { modelMode: value.modelMode } : {}), ...(isCostLimit(value.costLimit) ? { costLimit: value.costLimit } : {}) }
}
const readChat = (value: Kept): NewChat | null => {
  const { state, was, sentAt } = value
  const id = string(value.id)
  const conversationId = string(value.conversationId) || null
  if (!id || (state !== 'unsent' && state !== 'sending' && state !== 'failed' && state !== 'named') || (state === 'named') !== Boolean(conversationId)) return null
  return {
    id, state, conversationId, projectId: string(value.projectId) || null, folder: string(value.folder) || null, kind: value.kind === 'chat' ? 'chat' : 'code', title: string(value.title), content: string(value.content), model: string(value.model),
    was: Array.isArray(was) ? was.filter((old): old is string => typeof old === 'string') : [], choices: chosen(value.choices), sentAt: typeof sentAt === 'number' ? sentAt : 0,
  }
}
const stored = readKept(STORED)
let unsent = create()
for (const value of isKept(stored) && Array.isArray(stored.chats) ? stored.chats : []) {
  const chat = isKept(value) ? readChat(value) : null
  if (!chat) continue
  if (chat.state !== 'unsent') chats.set(chat.id, chat)
  else {
    // A duplicated tab has the same one stored, and either may send it under
    // that id. So what it holds goes on under a new id.
    unsent = { ...unsent, projectId: chat.projectId, folder: chat.folder, kind: chat.kind, was: [...chat.was, chat.id].slice(-50) }
    chats.set(unsent.id, unsent)
    setWords(unsent.id, wordsFor(chat.id))
    dropWords(chat.id)
  }
}
/** The new chat of this id, or the one that had it before the page was loaded again. */
const find = (id: string): NewChat | undefined => chats.get(id) ?? [...chats.values()].find(({ was }) => was.includes(id))
/** Sent before the page was loaded again. The list has to say whether they arrived. */
const unsure = new Set([...chats.values()].filter(({ state }) => state === 'sending' || state === 'failed').map(({ id }) => id))
/** What waited in a new chat nobody knows any more: shown in the empty one, but nothing goes out by itself. */
const toUnsent = (queue: string) => {
  if (!queueOf(queue).length) return
  pauseQueue(queue, true)
  moveQueue(queue, newChatQueue(unsent.id))
}
toUnsent(LEFT_QUEUE)

const NONE: WaitingChat[] = []
let waiting = NONE
const listeners = new Set<() => void>()
const emit = () => {
  // One that could not be sent is listed for as long as it holds something.
  const shown = [...chats.values()].filter((chat) => chat.state === 'sending' || (chat.state === 'failed' && holds(chat)))
  waiting = shown.length
    ? shown.reverse().map(({ id, title, model, projectId, folder, kind, state, sentAt }) => ({
        id, title, model, projectId, workdir: folder, ...(kind === 'chat' ? { kind } : {}), pinned: false, archived: false, createdAt: sentAt, updatedAt: sentAt, working: state === 'sending', waiting: state as WaitingChat['waiting'],
      }))
    : NONE
  // Of one the server has, only what the server does not know.
  keepForReload(STORED, { chats: [...chats.values()].map((chat) => (chat.state === 'named' ? { ...chat, title: '' } : chat)) }, { whole: true })
  listeners.forEach((listener) => listener())
}
const holds = (chat: NewChat) => Boolean(wordsFor(chat.id) || queueOf(newChatQueue(chat.id)).length)
const emptied = () => {
  if ([...chats.values()].some((chat) => chat.state === 'failed')) emit()
}
onWords(emptied)
onQueues(emptied)
emit()
const change = (id: string, patch: Partial<NewChat>) => {
  chats.set(id, { ...(chats.get(id) ?? create(id)), ...patch })
  if (id === unsent.id) unsent = chats.get(id)!
  emit()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const readWaiting = () => waiting

/** The first messages on their way, and those that could not be sent, newest first. */
export const useWaitingChats = (): WaitingChat[] => useSyncExternalStore(subscribe, readWaiting, readWaiting)
export const waitingChats = readWaiting

const readUnsent = () => unsent.id
/** The empty chat that "New chat" opens. */
export const unsentChat = readUnsent
export const newChat = (draftId: string): NewChat | undefined => chats.get(draftId)
export const useNewChat = (draftId: string | undefined): NewChat | undefined => {
  const read = () => (draftId ? chats.get(draftId) : undefined)
  return useSyncExternalStore(subscribe, read, read)
}

/** The new chat a page at "/" shows: the one its place in the history names, else the one not sent yet. */
export const draftAt = (state: unknown): string => {
  const { draft } = (state ?? {}) as { draft?: unknown }
  return (typeof draft === 'string' && find(draft)?.id) || unsent.id
}
/**
 * Whether only the list can say what the place `draft` is: the new chat was
 * sent before the page was loaded again, or this window does not know it.
 */
export const isUnsure = (draft: string | undefined): boolean => {
  if (!draft) return false
  const chat = find(draft)
  return !chat || unsure.has(chat.id)
}
export const useDraftAt = (state: unknown): string => {
  const read = () => draftAt(state)
  return useSyncExternalStore(subscribe, read, read)
}

/**
 * For links to a new chat. One from a chat that was sent has the same address
 * as that chat, and a link to the same address would take its place in the
 * history: Back could not return to it.
 */
export const useNewChatReplaces = (): false | undefined => (useNewChat(useDraftAt(useLocation().state))?.state === 'unsent' ? undefined : false)

export const setNewChatFolder = (draftId: string, folder: string | null): void => change(draftId, { folder })
export const setNewChatKind = (draftId: string, kind: ChatKind): void => {
  writeChatKind(kind)
  change(draftId, { kind })
}
export const setNewChatProject = (draftId: string, projectId: string | null): void => {
  if (chats.get(draftId)?.projectId !== projectId) change(draftId, { projectId })
}

/** Its first message went out: it is a chat of the list from now on, and "New chat" opens another one. */
export function newChatSent(draftId: string, { content, model, choices = null, projectId = null, workdir = null }: { content: string; model?: string; choices?: Choices | null; projectId?: string | null; workdir?: string | null }): void {
  if (draftId === unsent.id) unsent = create()
  unsure.delete(draftId)
  change(draftId, { state: 'sending', title: titleFrom(content), content: content.trim(), model: model ?? '', choices, projectId, folder: workdir, sentAt: Date.now() })
}
/** What waits behind its first message must not go out before it. */
export function newChatFailed(draftId: string): void {
  if (queueOf(newChatQueue(draftId)).length) pauseQueue(newChatQueue(draftId), true)
  change(draftId, { state: 'failed' })
}
/** Chosen in a chat that was sent: its own from now on. */
export const chooseIn = (draftId: string, choices: { model?: string; approvals?: ApprovalMode; efforts?: Record<string, string>; modelMode?: ModelMode | ''; costLimit?: number }): void => {
  const chat = chats.get(draftId)
  if (!chat || chat.state === 'unsent') return
  const { model = chat.model, ...rest } = choices
  change(draftId, { model, choices: chat.choices && { ...chat.choices, ...rest } })
}
/**
 * The chat that `content` is sent in. The server may have the first message of
 * one that failed, with only its answer lost; other words then are another
 * chat, which takes over what this one holds.
 */
export function chatFor(draftId: string, content: string): string {
  const chat = chats.get(draftId)
  if (chat?.state !== 'failed' || chat.content === content.trim()) return draftId
  const next = { ...chat, id: crypto.randomUUID() }
  chats.delete(draftId)
  unsure.delete(draftId)
  chats.set(next.id, next)
  moveQueue(newChatQueue(draftId), newChatQueue(next.id))
  setWords(next.id, wordsFor(draftId))
  dropWords(draftId)
  emit()
  return next.id
}
/** The server has it. What waited behind its first message goes along. */
export function newChatNamed(draftId: string, conversationId: string): void {
  unsure.delete(draftId)
  queueArrived(draftId, conversationId)
  change(draftId, { state: 'named', conversationId, content: '' })
}
onForgetChats((id) => {
  // Without an id: all but those that were never on the server.
  const draftId = id && draftOf(id)
  const gone = id ? (chat: string) => chat === id || chat === draftId : (chat: string) => !chats.has(chat) || chats.get(chat)!.state === 'named'
  dropWordsOf(gone)
  forgetClientIds(gone)
  for (const key of queuedChats()) if (!id || key === id) changeQueue(key, () => [])
  for (const chat of [...chats.values()]) if (chat.state === 'named' && gone(chat.id)) chats.delete(chat.id)
  emit()
})
/** The new chat that got this address in this window. */
export const draftOf = (conversationId: string): string | undefined => [...chats.values()].find((chat) => chat.conversationId === conversationId)?.id

/**
 * The list was read after the page was loaded: what was sent before that is
 * in it, or did not arrive. A chat that failed can also turn up there later,
 * when only the answer was lost. `complete` is false when it could not be read.
 */
export function newChatsListed(listed: (id: string) => boolean, complete: boolean): void {
  for (const { id, state, content } of [...chats.values()]) {
    if (!unsure.has(id) && state !== 'failed') continue
    if (listed(id)) {
      // After a reload its queue was paused because the page went away, not because it was stopped.
      if (state === 'failed' && unsure.has(id)) pauseQueue(newChatQueue(id), false)
      if (state === 'failed') takeWords(id, content)
      forgetClientIds((chat) => chat === id)
      newChatNamed(id, id)
    } else if (unsure.has(id)) {
      unsure.delete(id)
      newChatFailed(id)
      if (state === 'sending') returnWords(id, content)
    }
  }
  if (!complete) return
  for (const id of queuedNewChats()) {
    if (chats.has(id)) continue
    if (!listed(id)) toUnsent(newChatQueue(id))
    else {
      pauseQueue(newChatQueue(id), false)
      queueArrived(id, id)
    }
  }
}

export type Place = { to: string; draft?: string }
const at = (projectId: string | null) => (projectId ? `/?project=${encodeURIComponent(projectId)}` : '/')

/** Where a new chat that has no address yet opens. */
export const placeOf = ({ id, projectId }: Pick<NewChat, 'id' | 'projectId'>): Place => ({ to: at(projectId), draft: id })

/**
 * Where the page at "/" really belongs, or null when it is there already.
 * `draft` is what its place in the history names and `project` what its
 * address does; `listed` says whether the server has a chat of that id.
 */
export function settle(draft: string | undefined, project: string | null, listed: (id: string) => boolean): Place | null {
  const known = draft ? find(draft) : undefined
  if (known?.conversationId) return { to: `/c/${known.conversationId}` }
  // Sent before the app was loaded again, or it arrived and only the answer was lost.
  if (draft && known?.state !== 'sending' && known?.state !== 'unsent' && listed(draft)) return { to: `/c/${draft}` }
  if (known) {
    // Its project was changed here. One on its way has the project it was sent with.
    if (known.state !== 'sending') setNewChatProject(known.id, project)
    return null
  }
  // Opened anew. An unsent message is still in the project it was written for;
  // asked for in another project it moves there, without the folder of the old one.
  if (!project && unsent.projectId && (holds(unsent) || unsent.folder)) return { to: at(unsent.projectId), draft: unsent.id }
  if (unsent.projectId !== project) change(unsent.id, { projectId: project, folder: null })
  return { to: at(project), draft: unsent.id }
}

/** The chats of the list, with those that still wait for the server. */
export function useChats() {
  const query = useConversations()
  const extra = useWaitingChats()
  const items = query.data?.items
  const all = useMemo<Conversation[]>(() => (extra.length ? [...extra.filter((chat) => !items?.some(({ id }) => id === chat.id)), ...(items ?? [])] : (items ?? [])), [items, extra])
  return { ...query, items: all }
}
