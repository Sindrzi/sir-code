// The replies running right now, in this Worker's memory: what each has sent
// so far, and what the app asks of it from other requests.
//
// Everything here is plain data. The runtime does not let one request do I/O
// or settle promises for another, so nothing is called across requests: a
// reader follows `events`, and the reply itself looks at `stopRequested` and
// `detached` while it works. A restart clears all of it, which is right: the
// replies are gone too.

import type { ApprovalMode } from '../shared/config'
import type { ChatEvent } from '../shared/types'
import { scoped } from './scope'

/** Ask or Auto as the person chose it, and when. Plan is not for work that runs already. */
export type WorkMode = { mode: 'ask' | 'auto' | 'all'; at: number; n: number }

/** The mode chosen for a chat since the start of the app. */
export type ChosenMode = {
  /** The newest Ask or Auto. */
  work: WorkMode | null
  /** The newest choice, Plan included; null when the chat was only taken out of Auto. */
  chat: ApprovalMode | null
  /** What the database does not have yet. 'not-auto' only takes the chat out of Auto. */
  unsaved: { chat: ApprovalMode | 'not-auto'; helpers?: 'ask' | 'auto' | 'all' } | null
  /** Since when a request writes it, or 0: one at a time (chatMode.ts). */
  saving: number
  /** The number and the time of the newest choice. */
  n: number
  at: number
}

export type ReplyEntry = {
  conversationId: string
  replyId: string
  startedAt: number
  /** Its place in the order of replies, directions and Stops. */
  nth: number
  /** The app's id of the message being answered. */
  clientId?: string
  /** Everything the reply has sent, from its start. */
  events: ChatEvent[]
  ended: boolean
  /** The chat is reserved, but nothing of this reply is in the database yet: nobody can direct it, and it may still come to nothing. */
  opening: boolean
  /** A goal started it: while it opens, whatever the person does comes first. */
  yields: boolean
  /** The person came first, so it ends before it asks the model. */
  overtaken: boolean
  stopRequested: boolean
  /** Ask or Auto chosen while it runs, until the reply takes it before its next call. */
  mode: WorkMode | null
  /** What started it when that was not the computer: 'phone:<id>'. */
  startedBy: string
  /** The reply is held until the person allows something or answers. */
  waiting: boolean
  /** Tool calls that could move to the background now, and those asked to. */
  detachable: Set<string>
  detached: Set<string>
  /** Groups of calls whose every call is to move, also those not started yet. */
  detachedBatches: Set<string>
}

export function createRegistry() {
  const byConversation = new Map<string, ReplyEntry>()
  const byReply = new Map<string, ReplyEntry>()
  /** Phones removed since the start. */
  const barred = new Set<string>()
  const modes = new Map<string, ChosenMode>()
  /** Counts the choices of a mode, to tell which came after a request did. */
  let choices = 0

  /** The order in which requests arrived. A request takes its place before it waits for anything. */
  let arrived = 0
  /** The place of the last Stop of each chat. */
  const stops = new Map<string, number>()
  const stoppedSince = (conversationId: string, nth: number): boolean => (stops.get(conversationId) ?? 0) > nth
  /** Which phone wrote a direction, for the reply that it may wake. */
  const directedBy = new Map<string, string>()

  const modeOf = (conversationId: string): ChosenMode => {
    let chosen = modes.get(conversationId)
    if (!chosen) modes.set(conversationId, (chosen = { work: null, chat: null, unsaved: null, saving: 0, n: 0, at: 0 }))
    return chosen
  }
  const setWork = (chosen: ChosenMode, conversationId: string, mode: 'ask' | 'auto' | 'all') => {
    chosen.work = { mode, at: chosen.at, n: chosen.n }
    const entry = byConversation.get(conversationId)
    if (entry) entry.mode = chosen.work
  }

  return {
    begin(conversationId: string, replyId: string, startedBy = '', clientId?: string): ReplyEntry {
      if (byConversation.has(conversationId)) throw new Error('A reply is already running in this chat.')
      const entry: ReplyEntry = {
        conversationId,
        replyId,
        startedAt: Date.now(),
        nth: ++arrived,
        clientId,
        events: [],
        ended: false,
        opening: false,
        yields: false,
        overtaken: false,
        // Removed while this request was being prepared.
        stopRequested: barred.has(startedBy),
        mode: null,
        startedBy,
        waiting: false,
        detachable: new Set(),
        detached: new Set(),
        detachedBatches: new Set(),
      }
      byConversation.set(conversationId, entry)
      byReply.set(replyId, entry)
      return entry
    },
    push(replyId: string, event: ChatEvent): void {
      byReply.get(replyId)?.events.push(event)
    },
    end(replyId: string): void {
      const entry = byReply.get(replyId)
      if (!entry) return
      entry.ended = true
      byReply.delete(replyId)
      if (byConversation.get(entry.conversationId) === entry) byConversation.delete(entry.conversationId)
    },
    current: (conversationId: string): ReplyEntry | null => byConversation.get(conversationId) ?? null,
    /** Tells a goal's reply that has not begun to give way. `opened` waits until it has. */
    overtake(conversationId: string): void {
      const entry = byConversation.get(conversationId)
      if (entry?.opening && entry.yields) entry.overtaken = true
    },
    running: (): ReplyEntry[] => [...byConversation.values()],
    arrive: (): number => ++arrived,
    /** Known before the reply is asked to stop, and also when none runs any more. */
    noteStop: (conversationId: string, nth: number): void => void stops.set(conversationId, Math.max(nth, stops.get(conversationId) ?? 0)),
    stoppedSince,
    isStopping: (entry: ReplyEntry): boolean => entry.stopRequested || stoppedSince(entry.conversationId, entry.nth),
    /** Asks a reply to stop. False when nothing is running there. */
    stop(conversationId: string): boolean {
      const entry = byConversation.get(conversationId)
      if (!entry) return false
      entry.stopRequested = true
      return true
    },
    /** Asks every reply one phone started to stop, and any it would still start. */
    bar(startedBy: string): ReplyEntry[] {
      barred.add(startedBy)
      const theirs = [...byConversation.values()].filter((entry) => entry.startedBy === startedBy)
      for (const entry of theirs) entry.stopRequested = true
      return theirs
    },
    modeOf,
    choices: () => choices,
    /** The person chose a mode: the running reply has it at once, saveMode writes it. */
    choose(conversationId: string, mode: ApprovalMode): void {
      const chosen = modeOf(conversationId)
      Object.assign(chosen, { n: ++choices, at: Date.now(), chat: mode })
      chosen.unsaved = { ...chosen.unsaved, chat: mode, ...(mode === 'plan' ? {} : { helpers: mode }) }
      if (mode !== 'plan') setWork(chosen, conversationId, mode)
    },
    /** Takes a chat, its reply and its helpers out of Auto, and changes nothing else. */
    noAuto(conversationId: string): void {
      const chosen = modeOf(conversationId)
      Object.assign(chosen, { n: ++choices, at: Date.now(), chat: null })
      const waiting = chosen.unsaved?.chat
      chosen.unsaved = { chat: waiting === 'auto' || waiting === 'all' ? 'ask' : (waiting ?? 'not-auto'), helpers: 'ask' }
      setWork(chosen, conversationId, 'ask')
    },
    isBarred: (startedBy: string): boolean => barred.has(startedBy),
    directs: (messageId: string, startedBy: string): void => void (startedBy && directedBy.set(messageId, startedBy)),
    directorOf: (messageId: string): string => directedBy.get(messageId) ?? '',
    /** Asks a reply to let go of one running tool call. */
    detach(replyId: string, callId: string): boolean {
      const entry = byReply.get(replyId)
      if (!entry?.detachable.has(callId)) return false
      entry.detached.add(callId)
      return true
    },
    /** Asks a reply to let go of every call of one group. */
    detachBatch(replyId: string, batch: string): boolean {
      const entry = byReply.get(replyId)
      entry?.detachedBatches.add(batch)
      return Boolean(entry)
    },
  }
}

export const replies = scoped(createRegistry)

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Waits until a reply can be directed, or has come to nothing. */
export async function opened(entry: ReplyEntry): Promise<void> {
  while (entry.opening && !entry.ended) await pause(10)
}

/** Stops the reply running in a chat and waits until its work is saved. */
export async function stopAndWait(conversationId: string): Promise<boolean> {
  const running = replies.current(conversationId)
  if (!running) return true
  replies.stop(conversationId)
  for (let waited = 0; waited < 15_000 && !running.ended; waited += 50) await pause(50)
  return running.ended
}
