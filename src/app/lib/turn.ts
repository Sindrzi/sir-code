// Replies being generated, held outside React so they survive moving between
// chats. Several chats can work at the same time: a long turn in one does not
// block another. The page for a conversation renders its turn under the saved
// messages and folds it into the query cache when done.

import { useSyncExternalStore } from 'react'
import type { QueryClient, QueryKey } from '@tanstack/react-query'

import type { ApprovalMode } from '../../shared/config'
import type { ActivityStep, ApprovalRequest, ChatEvent, Conversation, InputImage, Me, Message, NewName, PersistentState, PlanDecision, PlanRequest, QuestionAnswer, QuestionRequest, TodoItem, ToolCall } from '../../shared/types'
import type { SecretRequest } from '../../shared/secrets'
import { api, ApiError, renamedSince, type ConversationPage } from './api'
import { clientIdFor, giveUpClientId, settleClientId, underOneId, untilAnswered } from './clientIds'
import { setGoal } from './goals'
import { forgetChats } from './keptForReload'
import { newChatFailed, newChatNamed, newChatSent, type Choices } from './newChats'
import { isPhone } from './platform'
import { promptQueueKey, type PromptQueuePage } from './promptQueue'
import { streamChat, streamLive, type ChatRequest } from './stream'
import { noComputer, reconnected } from './transport'

export type Turn = {
  /** Stable id of this turn, used to update and dismiss it. */
  key: string
  /** Set once the server has told us which conversation this is. */
  conversationId: string | null
  /** The empty chat a first message was sent from; it is the turn's chat until there is a conversation. */
  draftId: string | null
  /** The user message being answered (optimistic until `start` arrives). */
  userMessage: Message | null
  /** The prompt rewritten by an edit, if this turn is one. */
  editMessageId: string | null
  /** Saved rows this answer replaces; the page hides them while it runs. */
  replacedIds: string[]
  assistantMessageId: string | null
  text: string
  /** What the model is doing, in order: thoughts and tool calls, as they happen. */
  activity: ActivityStep[]
  /** When this turn began, for the running clock on the working timeline. */
  startedAt: number
  /** /btw: shown in the chat, never sent with later replies. */
  aside: boolean
  /** Tool calls made so far, latest state per call. */
  tools: ToolCall[]
  /** A dangerous tool held until the person allows or denies it. */
  approval: ApprovalRequest | null
  /** The mode the reply works in now; null until the server said. */
  mode: ApprovalMode | null
  /** Questions the model asked; the popup is open while this is set. */
  questions: QuestionRequest | null
  /** A key or password the model asks for; the form stays until it is saved or refused. */
  secret: SecretRequest | null
  /** A plan waiting for the person's decision; its card is open while this is set. */
  plan: PlanRequest | null
  /** Where the work stands of a reply in persistent mode. */
  persistent: PersistentState | null
  /** The plan the model keeps for this reply, newest version. */
  todos: TodoItem[] | null
  status: 'waiting' | 'streaming' | 'error'
  /** Set on a failed one when the chat on the server has something of it: the question stands there as it was asked. */
  saved: boolean
  error: string | null
  /** What kind of end that was. */
  errorCode: string | null
  model: string
  /** Ends the reply on the server; it keeps what it had. One that failed is over, and goes to the saved messages. */
  stop(): Promise<void>
}

const turns = new Map<string, Turn>()
// Turns aborted because a newer message replaced them: not a user stop.
const replaced = new Set<string>()
let snapshot: Turn[] = []
const listeners = new Set<() => void>()
const emit = () => {
  snapshot = [...turns.values()]
  listeners.forEach((listener) => listener())
}
const put = (turn: Turn) => {
  turns.set(turn.key, turn)
  emit()
}
const drop = (key: string) => {
  if (turns.delete(key)) emit()
}

/** Every turn in flight, in the order they started. */
export function useTurns(): Turn[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => snapshot,
    () => snapshot,
  )
}

/** The turn of a chat: by its conversation, or by the new chat it was sent from while it has none. A replaced reply can still be ending beside the new one, so the newest counts. */
export const turnOf = (list: Turn[], conversationId: string | undefined, draftId = conversationId): Turn | undefined =>
  list.findLast((turn) => (turn.conversationId ? turn.conversationId === conversationId : turn.draftId !== null && turn.draftId === draftId))

export type TurnResult = { conversationId: string; title: string; status: 'done' | 'error' }
const finishedListeners = new Set<(result: TurnResult) => void>()

/** Tells the shell when a reply finishes, so it can say so if the chat is not open. */
export function onTurnFinished(listener: (result: TurnResult) => void): () => void {
  finishedListeners.add(listener)
  return () => finishedListeners.delete(listener)
}

export type TurnStopped = { conversationId: string | null; draftId: string | null }
const stoppedListeners = new Set<(stopped: TurnStopped) => void>()

/** Tells listeners that the person stopped a reply, so its queue can wait. */
export function onTurnStopped(listener: (stopped: TurnStopped) => void): () => void {
  stoppedListeners.add(listener)
  return () => stoppedListeners.delete(listener)
}

const openListeners = new Set<(conversationId: string) => void>()

/** Tells the shell that a tool asked to show a chat. */
export function onOpenChat(listener: (conversationId: string) => void): () => void {
  openListeners.add(listener)
  return () => openListeners.delete(listener)
}

const localId = () => `local-${Math.random().toString(36).slice(2)}`

const titleOf = (client: QueryClient, conversationId: string) =>
  client.getQueryData<ConversationPage>(['conversation', conversationId])?.conversation.title ?? 'Your chat'

/**
 * Starts a turn. `onConversation` fires once when a new conversation's id is
 * known (so the page can navigate to it). Rejects only when the request was
 * refused before any reply began; stream errors end up on the turn itself.
 */
export async function startTurn(
  client: QueryClient,
  request: ChatRequest,
  options: {
    onConversation?: (conversation: Conversation) => void
    /** The server has the message, and the reply runs. */
    onStart?: (conversationId: string, chosenLater: boolean) => void
    live?: boolean
    /** What a new chat keeps from the moment it is sent. */
    choices?: Choices
    /** Joining again after a lost connection: what was on screen stays until the reply arrives. */
    shown?: Turn
    /** How often this message went out and met a reply that was gone a moment later. */
    tries?: number
  } = {},
): Promise<void> {
  const key = localId()
  const live = options.live === true
  const draftId = request.conversationId ? null : (request.draftId ?? crypto.randomUUID())
  // Sending again in the same chat replaces that chat's reply. Other chats
  // keep working: that is the point of a turn per conversation.
  const sameChat = turnOf([...turns.values()], request.conversationId, draftId ?? undefined)
  if (sameChat) {
    // Its error would stand in front of the new reply. Not awaited: it is gone at once, and the page is never without a turn.
    if (sameChat.status === 'error') void sameChat.stop()
    else if (live) return
    else {
      replaced.add(sameChat.key)
      await sameChat.stop()
    }
  }

  const controller = new AbortController()
  const rewrite = request.regenerate === true || Boolean(request.editMessageId)
  const kind = request.aside ? 'aside' : request.goal ? 'goal' : ''
  const clientId = !rewrite && !live && request.content ? (request.queued ?? clientIdFor(request.conversationId ?? draftId!, request.content, kind)) : undefined
  const settle = () => {
    if (clientId) settleClientId(clientId)
    if (request.queued)
      client.setQueryData<PromptQueuePage>(promptQueueKey(request.conversationId!), (old) => old && { ...old, items: old.items.filter((item) => item.id !== request.queued) })
  }
  // The saved messages this answer replaces. Keeping their ids lets the final
  // cache update drop exactly the old branch and keep steering messages that
  // arrived while the new answer was being written.
  const cached = request.conversationId
    ? (client.getQueryData<ConversationPage>(['conversation', request.conversationId])?.messages ?? [])
    : []
  let replacedIds: string[] = []
  let editedUser: Message | null = null
  // An answer to a side question stays one when it is written again.
  let aside = request.aside === true
  if (request.editMessageId) {
    const target = cached.find((message) => message.id === request.editMessageId)
    if (target) {
      editedUser = { ...target, content: request.content ?? target.content }
      aside = target.aside === true
      replacedIds = cached.filter((message) => message.createdAt > target.createdAt).map((message) => message.id)
    }
  } else if (request.regenerate) {
    const reply = request.replyId ? cached.find((message) => message.id === request.replyId) : undefined
    const lastUser = [...cached]
      .reverse()
      .find((message) => message.role === 'user' && (!reply || message.createdAt < reply.createdAt))
    aside = (reply?.aside ?? lastUser?.aside) === true
    if (lastUser) replacedIds = cached.filter((message) => message.createdAt > lastUser.createdAt).map((message) => message.id)
  }
  const optimisticUser: Message | null = editedUser
    ? editedUser
    : request.regenerate || live
      ? null
      : {
          id: localId(),
          conversationId: request.conversationId ?? '',
          role: 'user',
          content: request.content ?? '',
          model: null,
          interrupted: false,
          ...(clientId ? { clientId } : {}),
          ...(request.aside ? { aside: true } : {}),
          createdAt: Date.now(),
        }
  if (draftId) newChatSent(draftId, { ...request, choices: options.choices, content: request.content ?? '' })
  put({
    key,
    conversationId: request.conversationId ?? null,
    draftId,
    aside,
    userMessage: optimisticUser,
    editMessageId: request.editMessageId ?? null,
    replacedIds,
    assistantMessageId: null,
    text: '',
    activity: [],
    startedAt: Date.now(),
    tools: [],
    approval: null,
    questions: null,
    secret: null,
    plan: null,
    persistent: null,
    todos: null,
    mode: null,
    status: 'waiting',
    saved: false,
    error: null,
    errorCode: null,
    model: request.model ?? '',
    ...(options.shown && { ...options.shown, key }),
    stop: () => stop(),
  })
  lookSoon()

  // Closing the stream no longer ends the reply, so stopping asks the server.
  // Before the server has named the chat there is nobody to ask: the request
  // goes out as soon as it does.
  let stopped = false
  const waiting = new AbortController()
  let failedAt = 0
  let failed: { kept: boolean; below: boolean; question?: Message } = { kept: false, below: false }
  const stop = async () => {
    // As the server ends it: a new try that failed is dropped, and the question and the answer it was
    // to replace stay as they were, unless the server kept something of the new one.
    if (failedAt) {
      const turn = current() ?? null
      const again = Boolean(turn?.replacedIds.length || turn?.editMessageId)
      finish(again && !failed.kept && !failed.below ? null : partial(turn))
      if (again && turn?.conversationId) void client.invalidateQueries({ queryKey: ['conversation', turn.conversationId] })
      return
    }
    stopped = true
    waiting.abort()
    const id = turns.get(key)?.conversationId
    if (!id || !turns.get(key)?.assistantMessageId) return
    await stopReply(id, replaced.has(key)).catch(() => controller.abort())
  }

  const current = () => turns.get(key)
  const change = (fn: (turn: Turn) => Partial<Turn>) => {
    const turn = turns.get(key)
    if (turn) put({ ...turn, ...fn(turn) })
  }
  // The chat's name when the reply began.
  let nameBefore: string | undefined
  /** The chat, also once the turn is gone. */
  let namedChat = request.conversationId ?? null
  let notified = false
  const notify = (status: TurnResult['status'], conversationId: string | null) => {
    if (notified || stopped || !conversationId || controller.signal.aborted) return
    notified = true
    const result = { conversationId, title: titleOf(client, conversationId), status }
    finishedListeners.forEach((listener) => listener(result))
  }

  const finish = (message: Message | null, usage?: Me['usage'], status: TurnResult['status'] = 'done') => {
    const turn = current()
    if (!turn) return
    const id = turn.conversationId
    if (id) {
      client.setQueryData<ConversationPage>(['conversation', id], (old) => {
        if (!old) return old
        let messages = old.messages
        // With no replacement answer there is nothing to put in the old
        // branch's place; keep it rather than leaving the chat empty.
        const replaces = message !== null && !failed.below
        if (replaces && turn.replacedIds.length) messages = messages.filter((m) => !turn.replacedIds.includes(m.id))
        if (failed.question) messages = [...messages, failed.question]
        if (turn.editMessageId && turn.userMessage) {
          if (replaces) messages = messages.map((m) => (m.id === turn.editMessageId ? { ...m, content: turn.userMessage!.content } : m))
        } else if (turn.userMessage && !messages.some((m) => m.id === turn.userMessage!.id)) {
          messages = [...messages, turn.userMessage]
        }
        if (message) messages = [...messages.filter((m) => m.id !== message.id), message]
        return { ...old, messages, conversation: { ...old.conversation, updatedAt: Date.now() } }
      })
      if (usage) client.setQueryData<Me>(['me'], (old) => old && { ...old, usage })
      void client.invalidateQueries({ queryKey: ['conversations'] })
    }
    drop(key)
    notify(status, id)
  }

  // A stretch of thinking ends when the model calls a tool or starts answering.
  let openThought: Extract<ActivityStep, { kind: 'thought' }> | null = null
  let thoughtCount = 0
  // Every change makes a new step: earlier states of the turn, and rows that compare steps, keep the old one.
  const endThought = () => {
    const open = openThought
    if (!open) return
    openThought = null
    change((turn) => ({ activity: turn.activity.map((step) => (step === open ? { ...open, ms: Date.now() - open.startedAt } : step)) }))
  }

  const onEvent = (event: ChatEvent) => {
    if (!current()) return
    switch (event.type) {
      case 'start': {
        const isNew = !request.conversationId
        nameBefore = event.conversation.title
        namedChat = event.conversation.id
        if (clientId) settle()
        if (event.startedAt && live) change(() => ({ startedAt: event.startedAt!, replacedIds: event.replacedIds ?? [] }))
        // Only the server knows what this reply replaces; the times here may come from another clock.
        else change(() => ({ replacedIds: event.replacedIds ?? [] }))
        // The reply comes again from its beginning.
        if (draftId) newChatNamed(draftId, event.conversation.id)
        if (options.shown) change(() => ({ text: '', activity: [], tools: [], approval: null, questions: null, secret: null, plan: null, persistent: null, todos: null }))
        change((turn) => ({
          conversationId: event.conversation.id,
          userMessage: event.userMessage,
          assistantMessageId: event.assistantMessageId,
          model: event.conversation.model,
          mode: event.approvals ?? null,
          aside: turn.aside || event.userMessage.aside === true,
          ...(event.edited ? { editMessageId: event.userMessage.id } : {}),
        }))
        if (stopped) void stop()
        if (live) {
          // Its prompt, and whatever else reached the chat since the page loaded.
          // The new words of an edited question are saved with the answer, so the turn has them until then.
          if (!event.edited) change(() => ({ userMessage: null }))
          void client.invalidateQueries({ queryKey: ['conversation', event.conversation.id] })
        } else if (isNew) {
          client.setQueryData<ConversationPage>(['conversation', event.conversation.id], { conversation: event.conversation, messages: [event.userMessage] })
          client.setQueryData<{ items: Conversation[] }>(['conversations'], (old) => ({ items: [event.conversation, ...(old?.items ?? []).filter((chat) => chat.id !== event.conversation.id)] }))
          // A list asked for before the chat was there must not land on top.
          void client.invalidateQueries({ queryKey: ['conversations'] })
          options.onConversation?.(event.conversation)
        } else if (!rewrite) {
          client.setQueryData<ConversationPage>(['conversation', event.conversation.id], (old) =>
            // Sent again after a lost answer, it may have been read from the server meanwhile.
            !old || old.messages.some((message) => message.id === event.userMessage.id) ? old : { ...old, messages: [...old.messages, event.userMessage] },
          )
          change(() => ({ userMessage: null }))
        }
        // The chat goes on with what this reply works with, unless something else was chosen since.
        if (!live && !isNew && !event.chosenLater) client.setQueryData<ConversationPage>(['conversation', event.conversation.id], (old) => old && { ...old, conversation: { ...old.conversation, model: event.conversation.model, effort: event.conversation.effort, modelMode: event.conversation.modelMode, costLimit: event.conversation.costLimit } })
        options.onStart?.(event.conversation.id, event.chosenLater === true)
        break
      }
      case 'mode':
        // Auto answers the card for a path outside the chat's folder, unless the app's own keys could be there.
        change((turn) => ({ mode: event.mode, ...((event.mode === 'all' || (event.mode === 'auto' && !turn.approval?.keys)) && turn.approval?.kind === 'outside' ? { approval: null } : {}) }))
        break
      case 'persistent': {
        const { type: _, ...state } = event
        change(() => ({ persistent: state }))
        break
      }
      case 'delta':
        endThought()
        change((turn) => ({ text: turn.text + event.text, status: 'streaming' }))
        break
      case 'note': {
        // The text just streamed was a comment on the work, not the answer:
        // take it back out and place it in the timeline where it belongs.
        endThought()
        // The model does not take a level it was said to have, so the slider asks again.
        if (event.notice) void client.invalidateQueries({ queryKey: ['models'] })
        change((turn) => {
          const steps = [...turn.activity]
          const note = event.text.trim()
          if (note) {
            const at = Math.max(0, Math.min(event.at ?? steps.length, steps.length))
            steps.splice(at, 0, { kind: 'note', text: note, startedAt: Date.now(), ms: 0, ...(event.notice ? { notice: true } : {}) })
          }
          const text = turn.text.endsWith(event.text) ? turn.text.slice(0, turn.text.length - event.text.length) : turn.text
          return { text, activity: steps, status: 'streaming' }
        })
        break
      }
      case 'withdraw': {
        // Not a comment for the activity timeline: the model took it back, or
        // a direction came. Then it stays in the chat, before the direction.
        endThought()
        const { kept, before } = event
        if (kept)
          client.setQueryData<ConversationPage>(['conversation', kept.conversationId], (old) => {
            if (!old || old.messages.some((message) => message.id === kept.id)) return old
            const at = old.messages.findIndex((message) => message.id === before)
            return { ...old, messages: old.messages.toSpliced(at < 0 ? old.messages.length : at, 0, kept) }
          })
        change((turn) => ({
          text: turn.text.endsWith(event.text) ? turn.text.slice(0, turn.text.length - event.text.length) : turn.text,
          status: 'streaming',
        }))
        break
      }
      case 'reasoning': {
        // `part` says which thought this is: a new one after each tool result.
        if ((event.part ?? 0) !== thoughtCount - 1) endThought()
        change((turn) => {
          const before = openThought
          if (!before) thoughtCount++
          const thought = { ...(before ?? { kind: 'thought' as const, text: '', startedAt: Date.now(), ms: 0 }) }
          thought.text += event.text
          openThought = thought
          return { activity: before ? turn.activity.map((step) => (step === before ? thought : step)) : [...turn.activity, thought], status: 'streaming' }
        })
        break
      }
      case 'approval':
        change(() => ({ approval: event.approval, status: 'streaming' }))
        break
      case 'questions':
        change(() => ({ questions: event.request, status: 'streaming' }))
        break
      case 'secret':
        change(() => ({ secret: event.request, status: 'streaming' }))
        break
      case 'plan':
        change(() => ({ plan: event.request, status: 'streaming' }))
        break
      case 'todos':
        change(() => ({ todos: event.todos, status: 'streaming' }))
        break
      case 'tool': {
        endThought()
        change((turn) => {
          const steps = [...turn.activity]
          const index = steps.findIndex((step) => step.kind === 'tool' && step.tool.id === event.tool.id)
          const previous = index >= 0 ? steps[index] : null
          const startedAt = previous?.kind === 'tool' ? previous.startedAt : Date.now()
          const step: ActivityStep = { kind: 'tool', tool: event.tool, startedAt, ms: previous?.ms ?? 0 }
          if (index >= 0) steps[index] = step
          else steps.push(step)
          const rest = turn.tools.filter((tool) => tool.id !== event.tool.id)
          // The question about a folder's settings has no call of its own, and comes before every call.
          const approval = turn.approval?.id === event.tool.id || turn.approval?.tool === 'claude_settings' ? null : turn.approval
          // The answer arrived (or the tool failed), so the popup is done.
          const questions = turn.questions?.id === event.tool.id && event.tool.status !== 'running' && event.tool.status !== 'pending' ? null : turn.questions
          const secret = turn.secret?.id === event.tool.id && event.tool.status !== 'running' && event.tool.status !== 'pending' ? null : turn.secret
          const plan = turn.plan?.id === event.tool.id && event.tool.status !== 'running' && event.tool.status !== 'pending' ? null : turn.plan
          return { activity: steps, tools: [...rest, event.tool], approval, questions, secret, plan, status: 'streaming' }
        })
        break
      }
      case 'steer': {
        // The running reply took the direction. Show the person's message where
        // it happened; the dedupe covers the copy the page already added.
        const conversationId = event.message.conversationId
        client.setQueryData<ConversationPage>(['conversation', conversationId], (old) => {
          if (!old || old.messages.some((message) => message.id === event.message.id)) return old
          return { ...old, messages: [...old.messages, event.message] }
        })
        break
      }
      case 'open_chat':
        openListeners.forEach((listener) => listener(event.conversationId))
        break
      case 'chats_changed': {
        const { created, updated, deletedId } = event.changed
        if (created) {
          client.setQueryData<{ items: Conversation[] }>(['conversations'], (old) =>
            old ? { items: [created, ...old.items.filter((chat) => chat.id !== created.id)] } : { items: [created] },
          )
        }
        if (updated) {
          client.setQueryData<{ items: Conversation[] }>(['conversations'], (old) =>
            old && { items: old.items.map((chat) => (chat.id === updated.id ? updated : chat)) },
          )
          client.setQueryData<ConversationPage>(['conversation', updated.id], (old) => old && { ...old, conversation: updated })
        }
        if (deletedId) {
          client.setQueryData<{ items: Conversation[] }>(['conversations'], (old) => old && { items: old.items.filter((chat) => chat.id !== deletedId) })
          client.removeQueries({ queryKey: ['conversation', deletedId] })
          forgetChats(deletedId)
        }
        // A new empty chat has no update object, and another tab may have
        // changed more than this event names.
        void client.invalidateQueries({ queryKey: ['conversations'] })
        break
      }
      case 'done':
        markShown(event.message.id)
        // The chat may have got its name while the reply was written.
        // The rest of the row is as it was before the reply: the person may have
        // moved, pinned, archived or renamed the chat since.
        if (event.conversation && event.conversation.title !== nameBefore) {
          const { id, title } = event.conversation
          client.setQueryData<ConversationPage>(['conversation', id], (old) => old && { ...old, conversation: { ...old.conversation, title } })
        }
        // The picker compares the speeds of the person's own replies.
        if (event.message.speed?.fast?.served) void client.invalidateQueries({ queryKey: ['models'] })
        finish(event.message, event.usage)
        break
      case 'error':
        failedAt = Date.now()
        failed = { kept: event.kept === true, below: event.below === true, question: event.question }
        markShown(current()?.assistantMessageId)
        // Its list was read again: the model may be gone from it.
        if (event.code === 'model_refused') void client.invalidateQueries({ queryKey: ['models'] })
        change(() => ({ status: 'error', saved: failed.kept || failed.below, error: event.message, errorCode: event.code ?? null, persistent: null, approval: null, questions: null, secret: null, plan: null }))
        notify('error', current()?.conversationId ?? null)
        break
    }
  }

  // A reply stopped or cut short keeps what it had, including the thinking and
  // the tool calls that came with it.
  const partial = (turn: Turn | null): Message | null => {
    if (!turn?.assistantMessageId || !turn.conversationId) return null
    // A stop during tool work may have no answer text yet; the timeline is
    // still work the person can continue from.
    if (!turn.text.trim() && !turn.activity.length) return null
    // In the place of an older answer it has to be more than thoughts.
    if (turn.replacedIds.length && !turn.text.trim() && !turn.tools.length) return null
    return {
      id: turn.assistantMessageId,
      conversationId: turn.conversationId,
      role: 'assistant',
      content: turn.text,
      model: turn.model || null,
      interrupted: true,
      ...(turn.aside ? { aside: true } : {}),
      createdAt: failedAt || Date.now(),
      ...(turn.tools.length ? { tools: turn.tools } : {}),
      ...(turn.activity.length ? { activity: turn.activity, durationMs: (failedAt || Date.now()) - turn.startedAt } : {}),
    }
  }

  const tellStopped = (conversationId: string | null) => {
    if (!replaced.delete(key)) stoppedListeners.forEach((listener) => listener({ conversationId, draftId }))
  }
  const ended = () => {
    const id = current()?.conversationId ?? null
    finish(partial(current() ?? null))
    if (id) void client.invalidateQueries({ queryKey: ['conversation', id] })
    tellStopped(id)
  }

  /** Sends the message, again if the connection is lost before the server has said a word. */
  const deliver = () =>
    untilAnswered(() => streamChat({ ...request, ...(draftId ? { draftId } : {}), clientId }, { signal: controller.signal, onEvent }), {
      over: () => !clientId || Boolean(current()?.assistantMessageId),
      signals: [waiting.signal, controller.signal],
    })

  /**
   * The connection was lost in the middle of a reply that goes on without this
   * window. Once it is back, joins the reply, or shows how it ended. False when
   * the connection does not come back by itself.
   */
  const carryOn = async (turn: Turn, conversationId: string): Promise<boolean> => {
    while (await reconnected(controller.signal)) {
      try {
        if ((await runningNow()).some((item) => item.replyId === turn.assistantMessageId)) {
          // With no pause in between, so the page never shows the chat without its reply.
          turns.delete(key)
          await startTurn(client, { conversationId }, { live: true, shown: turn })
          return true
        }
        const page = await loadPage(client, conversationId)
        const answer = page.messages.find((message) => message.id === turn.assistantMessageId)
        markShown(turn.assistantMessageId)
        void client.invalidateQueries({ queryKey: ['me'] })
        void client.invalidateQueries({ queryKey: ['conversations'] })
        drop(key)
        notify(answer && !answer.interrupted ? 'done' : 'error', conversationId)
        return true
      } catch (error) {
        if (error instanceof ApiError) return false
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
    }
    return false
  }

  try {
    if (live) {
      if (!(await streamLive(request.conversationId!, { signal: controller.signal, onEvent }))) {
        if (options.shown) await loadPage(client, request.conversationId!).catch(() => {})
        return drop(key)
      }
    } else await deliver()
    // Nothing says that a first message arrived, also when it was stopped: the words go back.
    if (draftId && current() && !current()?.conversationId && !replaced.has(key)) throw new ApiError(0, 'Could not reach the server.')
    if (stopped && current()) {
      markShown(current()?.assistantMessageId)
      return ended()
    }
    // Its last words came before the stop did, and closed the turn.
    if (stopped) return tellStopped(namedChat)
    // The stream closed without `done` or `error`: treat whatever arrived as the reply.
    if (current()?.status !== 'error') {
      markShown(current()?.assistantMessageId)
      finish(partial(current() ?? null))
    }
  } catch (error) {
    if (controller.signal.aborted) return ended()
    if (clientId) giveUpClientId(clientId)
    const turn = current()
    if (turn?.assistantMessageId && turn.conversationId && !(error instanceof ApiError) && (await carryOn(turn, turn.conversationId))) return
    if (controller.signal.aborted) return ended()
    drop(key)
    // The connection was lost, not the reply: it goes on, so join it again.
    if (turn?.assistantMessageId && turn.conversationId && (await runningNow().catch(() => [])).some((item) => item.replyId === turn.assistantMessageId)) {
      return joinReply(client, turn.conversationId)
    }
    // It had arrived the first time and is answered: show the chat as it is now.
    const sentTo = error instanceof ApiError && error.code === 'sent' ? (request.conversationId ?? error.conversationId) : undefined
    if (sentTo) {
      settle()
      if (draftId) newChatNamed(draftId, sentTo)
      const page = await loadPage(client, sentTo)
      void client.invalidateQueries({ queryKey: ['conversations'] })
      if (draftId) options.onConversation?.(page.conversation)
      return
    }
    // Another window sent it, or the person took it back.
    if (error instanceof ApiError && error.code === 'taken') return settle()
    // Another window stopped the reply before this one; the message waits in its place.
    if (error instanceof ApiError && error.code === 'paused' && request.queued) {
      client.setQueryData<PromptQueuePage>(promptQueueKey(request.conversationId!), (old) => old && { ...old, paused: true })
      return void client.invalidateQueries({ queryKey: promptQueueKey(request.conversationId!) })
    }
    if (live) return void client.invalidateQueries({ queryKey: ['conversation', request.conversationId] })
    // The chat started replying on its own a moment ago: the message joins it.
    if (error instanceof ApiError && error.code === 'busy' && !rewrite && request.conversationId && request.content) {
      const reply = (await runningNow()).find((item) => item.conversationId === request.conversationId)
      if (request.queued) {
        // It waits in its place until this reply is over.
        if (reply) void joinReply(client, request.conversationId)
        else await new Promise((resolve) => setTimeout(resolve, 500))
        return
      }
      const again = () => startTurn(client, request, { ...options, tries: (options.tries ?? 1) + 1 })
      const more = (options.tries ?? 1) < 4
      if (request.goal) {
        // As a direction it would only be read once.
        await setGoal(client, request.conversationId, request.content)
        if (reply) void joinReply(client, request.conversationId)
        return
      }
      if (!reply && more) return again()
      if (reply) {
        const ended = await steerReply(client, { conversationId: request.conversationId, replyId: reply.replyId, content: request.content, images: request.images }).catch((failure: unknown) => {
          // That reply is over, or gave way to this message.
          if (more && failure instanceof ApiError && (failure.code === 'finished' || failure.code === 'not_found')) return true
          throw failure instanceof ApiError ? failure : new ApiError(0, 'Could not reach the server.')
        })
        if (ended) return again()
        void client.invalidateQueries({ queryKey: ['conversation', request.conversationId] })
        void joinReply(client, request.conversationId)
        return
      }
    }
    if (draftId && !turn?.conversationId) newChatFailed(draftId)
    notify('error', turn?.conversationId ?? null)
    if (error instanceof ApiError) throw error
    throw new ApiError(0, 'Could not reach the server.')
  } finally {
    replaced.delete(key)
  }
}

/** Gives a running reply a direction. Said again after a lost answer, it is added once. */
export async function steerReply(client: QueryClient, { conversationId, ...direction }: { conversationId: string; replyId: string; content: string; images?: InputImage[] }): Promise<void> {
  const { message } = await underOneId(conversationId, direction.content, (clientId) => api<{ message: Message }>('/chat/steer', { method: 'POST', json: { conversationId, clientId, ...direction } }))
  client.setQueryData<ConversationPage>(['conversation', conversationId], (old) =>
    !old || old.messages.some((known) => known.id === message.id) ? old : { ...old, messages: [...old.messages, message] },
  )
}

const loadPage = async (client: QueryClient, conversationId: string): Promise<ConversationPage> => {
  const page = await api<ConversationPage>(`/conversations/${conversationId}`)
  client.setQueryData(['conversation', conversationId], page)
  return page
}

/** A stop by the person also holds the chat's queue; one that makes room for the next message does not. */
const stopReply = (conversationId: string, replaced: boolean) => api('/chat/stop', { method: 'POST', json: { conversationId, ...(replaced ? { replaced } : {}) } })

/** Shows a reply this window did not start, from its beginning. */
export const joinReply = (client: QueryClient, conversationId: string): Promise<void> => startTurn(client, { conversationId }, { live: true })

export type RunningReply = { conversationId: string; replyId: string; waiting: boolean }
const lookNow = () => api<{ items: RunningReply[]; named?: NewName[]; /** Programs of the cloud for this phone. */ jobs?: string[] }>('/chat/running')
const runningNow = async () => (await lookNow()).items

/** Changes what is kept without calling it fresh: the rest of it may be old. */
function putAsOld(client: QueryClient, queryKey: QueryKey, data: object): void {
  const { dataUpdatedAt, isInvalidated } = client.getQueryState(queryKey)!
  client.setQueryData(queryKey, data, { updatedAt: dataUpdatedAt })
  if (isInvalidated) void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' })
}

/** Shows the names chats just got. One the model made not where another title stands by now: the person gave it. */
function showNames(client: QueryClient, named: NewName[], asked: number): void {
  for (const { conversationId, was, title } of named) {
    if (renamedSince(conversationId, asked)) continue
    const stale = (chat: Conversation) => chat.id === conversationId && chat.title !== title && (was === undefined || chat.title === was)
    for (const [key, old] of client.getQueriesData<{ items: Conversation[] }>({ queryKey: ['conversations'] }))
      if (old?.items.some(stale)) putAsOld(client, key, { ...old, items: old.items.map((chat) => (stale(chat) ? { ...chat, title } : chat)) })
    const page = client.getQueryData<ConversationPage>(['conversation', conversationId])
    if (page && stale(page.conversation)) putAsOld(client, ['conversation', conversationId], { ...page, conversation: { ...page.conversation, title } })
    // Made elsewhere a moment ago. Once: a chat may be too old for the list.
    const list = client.getQueryData<{ items: Conversation[] }>(['conversations'])
    if (!list || lookedFor.has(conversationId) || list.items.some((chat) => chat.id === conversationId)) continue
    lookedFor.add(conversationId)
    void client.invalidateQueries({ queryKey: ['conversations'] })
  }
}
const lookedFor = new Set<string>()

let running: RunningReply[] = []
// `running` is a moment old, so it may still name a reply this window has just
// shown to its end. Joining that one again would show an empty row.
const shown = new Set<string>()
let joinable: RunningReply[] = []
const runningListeners = new Set<() => void>()
const emitRunning = () => {
  joinable = running.filter((reply) => !shown.has(reply.replyId))
  runningListeners.forEach((listener) => listener())
}
const markShown = (replyId: string | null | undefined) => {
  if (!replyId) return
  shown.add(replyId)
  emitRunning()
}

/** The replies the server is working on that this window could join. */
export const joinableReplies = (): RunningReply[] => joinable

export const useJoinableReplies = (): RunningReply[] =>
  useSyncExternalStore(
    (listener) => {
      runningListeners.add(listener)
      return () => runningListeners.delete(listener)
    },
    joinableReplies,
    joinableReplies,
  )

const WATCH_EVERY = 1_500
const WATCH_CALM = 6_000
/** On a phone in a pocket only a notification waits for it. */
const WATCH_HIDDEN = 12_000

/** Follows which chats are replying and which got a name, for as long as the app is open. */
/** A calm watch does not wait out its pause when a reply begins. */
let lookSoon = () => {}

export function watchReplies(client: QueryClient): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const look = async () => {
    try {
      const asked = performance.now()
      const { items, named = [], jobs } = await lookNow()
      if (stopped) return
      if (jobs?.length) void import('../remote/python').then(({ takePhoneJob }) => takePhoneJob(jobs))
      showNames(client, named, asked)
      const key = (list: RunningReply[]) => list.map((item) => `${item.replyId}:${item.waiting}`).join()
      if (key(items) !== key(running)) {
        const ended = running.filter((before) => !items.some((item) => item.replyId === before.replyId))
        running = items
        emitRunning()
        client.setQueryData<{ items: Conversation[] }>(['conversations'], (old) =>
          old && {
            items: old.items.map((chat) => {
              const reply = items.find((item) => item.conversationId === chat.id)
              return { ...chat, working: Boolean(reply), needsApproval: reply?.waiting ?? false }
            }),
          },
        )
        // A chat unknown to the list may have been created by an agent.
        void client.invalidateQueries({ queryKey: ['conversations'] })
        for (const reply of ended) {
          // A reply shown in this window puts its answer in place itself. One that has not
          // begun may be this very reply; a turn that failed or shows another one is not.
          if ([...turns.values()].some((turn) => turn.conversationId === reply.conversationId && (turn.assistantMessageId ? turn.assistantMessageId === reply.replyId : turn.status !== 'error'))) continue
          void client.invalidateQueries({ queryKey: ['conversation', reply.conversationId] })
        }
      }
    } catch {
      /* the server is restarting; look again */
    }
    // Each look costs the service a request, or the phone some power, so it is often only while there is work.
    const calm = noComputer() && !running.length && ![...turns.values()].some((turn) => turn.status !== 'error')
    if (!stopped) timer = setTimeout(() => void look(), typeof document !== 'undefined' && document.hidden && isPhone() ? WATCH_HIDDEN : calm ? WATCH_CALM : WATCH_EVERY)
  }
  lookSoon = () => {
    clearTimeout(timer)
    if (!stopped) timer = setTimeout(() => void look(), WATCH_EVERY)
  }
  void look()
  return () => {
    stopped = true
    lookSoon = () => {}
    clearTimeout(timer)
  }
}

/**
 * Sends the person's answer about one held tool. The reply is polling for it,
 * so this unblocks the work either way.
 */
export async function decideApproval(approvalId: string, decision: 'approve' | 'deny'): Promise<void> {
  await api(`/approvals/${encodeURIComponent(approvalId)}`, { method: 'POST', json: { decision } })
  for (const turn of turns.values()) if (turn.approval?.id === approvalId) put({ ...turn, approval: null })
}

/**
 * Sends the person's answers to the questions the model asked. The reply is
 * waiting for them, so this lets the work continue.
 */
export async function answerQuestions(requestId: string, answers: QuestionAnswer[]): Promise<void> {
  await api(`/questions/${encodeURIComponent(requestId)}`, { method: 'POST', json: { answers } })
  for (const turn of turns.values()) if (turn.questions?.id === requestId) put({ ...turn, questions: null })
}

/** The form for a secret was answered; the reply goes on by itself. */
export function closeSecret(requestId: string): void {
  for (const turn of turns.values()) if (turn.secret?.id === requestId) put({ ...turn, secret: null })
}

/** Sends the person's decision on a presented plan; the reply is waiting for it. */
export async function decidePlan(requestId: string, decision: PlanDecision, feedback?: string): Promise<void> {
  await api(`/plans/${encodeURIComponent(requestId)}`, { method: 'POST', json: { decision, ...(feedback ? { feedback } : {}) } })
  for (const turn of turns.values()) if (turn.plan?.id === requestId) put({ ...turn, plan: null })
}

/** Removes one turn's error, so its page is back to the messages the server holds. */
export function dismissTurn(key: string) {
  const turn = turns.get(key)
  if (turn?.status === 'error') void turn.stop()
  else drop(key)
}

/** The turns as they are now, outside React. */
export const currentTurns = (): Turn[] => snapshot
