import { useQueryClient } from '@tanstack/react-query'
import { worksAlone } from '../../shared/config'
import { motion } from 'motion/react'
import { ArrowDown, ArrowUpRight, CodeXml, Folder, FolderOpen, KeyRound, MessageCircle, RefreshCw, X } from 'lucide-react'
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'

import { BRAND, compactLabel, DEFAULT_COMPACT_TOKENS, DEFAULT_EFFORT, DEFAULT_MODEL, MAX_COMPACT_TOKENS, MAX_MESSAGE_CHARS, MIN_COMPACT_TOKENS, otherKind, parseCompactSize, SUGGESTIONS, type ApprovalMode, type ModelMode } from '../../shared/config'
import { chatPlace } from '../../shared/chatPlace'
import { initPrompt } from '../../shared/initPrompt'
import { joinPrompt, settingsFor, splitPrompt } from '../../shared/queuedPrompt'
import { KEYS_IN_CLOUD, KEYS_IN_PHONE } from '../../shared/keyStore'
import type { ChatKind, Conversation, InputImage, Message, Project } from '../../shared/types'
import { ApprovalCard } from '../components/ApprovalCard'
import { ChatUsage } from '../components/ChatUsage'
import { AttachmentPreview } from '../components/AttachmentPreview'
import { Composer } from '../components/Composer'
import { FileBase, FileChat } from '../components/FileLink'
import { AssistantMessage, UserMessage } from '../components/Message'
import { MessageQueue } from '../components/MessageQueue'
import { PersistentStatus } from '../components/ModelModes'
import { PlanCard } from '../components/PlanCard'
import { ProjectPicker } from '../components/ProjectPicker'
import { QuestionCard } from '../components/QuestionCard'
import { SecretCard } from '../components/SecretCard'
import { QuoteSelection } from '../components/QuoteSelection'
import { AppsPanelButton, Mark, PhoneBar } from '../components/Shell'
import { LetterIcons } from '../components/SiteIcon'
import { GoalBar } from '../components/GoalBar'
import { SubagentBar } from '../components/Subagents'
import { TaskNoticeCard } from '../components/TaskNoticeCard'
import { TodoCard } from '../components/TodoCard'
import { VoiceMode } from '../components/VoiceMode'
import { ChangedElsewhere, FileChanges, UndoDialog } from '../components/UndoChanges'
import { UsageDialog } from '../components/UsageDialog'

import { Popover, Spinner, useToast } from '../components/ui'
import { ApiError, api, useConversation, useConversations, useDuplicateConversation, useMe, useModels, useProject, useRenameConversation, useSaveSettings, useSetConversationModel, useSettings, type ConversationPage } from '../lib/api'
import { readApprovalMode, writeApprovalMode } from '../lib/approvals'
import { dropHeldMode, heldMode, holdMode, pickMode } from '../lib/chatMode'
import { ReplyMode, replyModeToSay } from '../components/ApprovalPicker'
import { useNeverAuto } from '../remote/session'
import { lastUndoable, UNKEPT, useCheckpoints } from '../lib/checkpoints'
import {
  changeQueue,
  idOnServer,
  isLocalRow,
  localRow,
  mergeQueue,
  queueArrived,
  newChatQueue,
  pauseQueue,
  queueOf,
  useQueues,
  type QueuedMessage,
} from '../lib/queuedMessages'
import { untilLabel } from '../lib/format'
import { isNotice, isUnanswered, messageActions, writtenMessages } from '../lib/notices'
import { chatFor, chooseIn, draftOf, isUnsure, newChat, newChatsListed, placeOf, setNewChatFolder, setNewChatKind, settle, useDraftAt, useNewChat, type Place } from '../lib/newChats'
import { openProjectMemory } from '../lib/projectMemory'
import { desktop } from '../lib/desktop'
import { arrived } from '../lib/clientIds'
import { openExport } from '../lib/chatFiles'
import { promptQueueApi, promptQueueKey, usePromptQueue, type PromptQueuePage } from '../lib/promptQueue'
import { useAway } from '../remote/session'
import { cx } from '../lib/cx'
import { carryEffort, chatModel, MODEL_STORAGE_KEY, resolveSavedModel } from '../lib/modelGroups'
import { shellMessage, typedText } from '../lib/composerKeys'
import { endGoal, isLive, loadGoal, setGoal, stopGoal, useGoal } from '../lib/goals'
import { goalCommand, goalLine } from '../../shared/goal'
import { writeTheme } from '../lib/theme'
import { byComputer, isPhone, ON_COMPUTER, mayApprove, mayUseMode } from '../lib/platform'
import { inPhone, noComputer } from '../lib/transport'
import { Follower } from '../lib/follower'
import { readerActs } from '../lib/shownFormat'
import { onFormatted } from '../lib/useFormat'
import { forgetChats } from '../lib/keptForReload'
import { composerOpened, joinWords, returnWords, setWords, withoutWords, wordsFor } from '../lib/returnedWords'
import { answerQuestions, closeSecret, decideApproval, decidePlan, dismissTurn, onTurnFinished, joinReply, onTurnStopped, startTurn, steerReply, turnOf, useJoinableReplies, useTurns } from '../lib/turn'
import { usePhone } from '../lib/phoneLayout'

const EFFORTS_KEY = 'efforts'
/** The models that new chats use Fast with. Persistent is never kept for the next chat. */
const FAST_KEY = 'fast-models'
/** How many rows of a chat are drawn at once, newest first. */
const OPENING_ROWS = 30

/** What a reader does to move on from where the page put them. */
const ACTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

export function Chat() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const startProject = params.get('project')
  const location = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()
  const toast = useToast()
  const { data: me } = useMe()
  // Which chat this is. `chat` stays the same while a new one gets its address,
  // so nothing that is kept for it changes hands; `address` is where it is on
  // the server, once it is there.
  const draftId = useDraftAt(location.state)
  const chat = id ? (draftOf(id) ?? id) : draftId
  const fresh = useNewChat(chat)
  const address = id ?? fresh?.conversationId ?? undefined
  const addressNow = useCallback(() => id ?? newChat(chat)?.conversationId ?? undefined, [id, chat])
  const inHistory = (location.state as { draft?: string } | null)?.draft
  const list = useConversations()
  const listed = list.data?.items
  const isListed = useCallback((wanted: string) => Boolean(listed?.some((item) => item.id === wanted)), [listed])
  // After the page was loaded again only the list knows whether a new chat arrived.
  const asking = list.fetchStatus === 'fetching' || (!listed && !list.isError)
  const opening = !id && isUnsure(inHistory)
  useEffect(() => {
    if (!asking) newChatsListed(isListed, list.isSuccess)
  }, [asking, isListed, list.isSuccess])
  const go = useCallback((place: Place, replace = false) => void navigate(place.to, { replace, ...(place.draft ? { state: { draft: place.draft } } : {}) }), [navigate])
  useEffect(() => {
    if (id || (opening && asking)) return
    const place = settle(inHistory, startProject, isListed)
    if (place) go(place, true)
  }, [id, inHistory, startProject, isListed, opening, asking, fresh?.conversationId, go])
  const page = useConversation(id)
  const turns = useTurns()
  const setConversationModel = useSetConversationModel()
  const duplicate = useDuplicateConversation()
  const renameConversation = useRenameConversation()

  const phone = usePhone()
  const [draft, setDraft] = useState(() => wordsFor(chat))
  const draftNow = useRef(draft)
  /** The chat on screen; null once this page is left. */
  const openChat = useRef<string | null>(chat)
  /** Changes this chat's message box, on the screen or for when it is opened again. */
  const putWords = useCallback(
    (update: (current: string) => string) => {
      const open = openChat.current === chat
      const next = update(open ? draftNow.current : wordsFor(chat))
      if (open) {
        draftNow.current = next
        setDraft(next)
      }
      setWords(chat, next)
    },
    [chat],
  )
  const [usageOpen, setUsageOpen] = useState(false)
  const closeUsage = useCallback(() => setUsageOpen(false), [])
  const [undoing, setUndoing] = useState<string | null>(null)
  const closeUndo = useCallback(() => setUndoing(null), [])
  useEffect(() => setUndoing(null), [chat])
  const [highlightMessage, setHighlightMessage] = useState<string | null>(null)
  // Every chat keeps its own queue, so moving between conversations never
  // throws away messages waiting for the one in front of them.
  const { items: queues, paused: pausedQueues } = useQueues()
  const [savedModel, setSavedModel] = useState(() => {
    // Any id the server knows is kept, including models from connected APIs.
    const saved = localStorage.getItem(MODEL_STORAGE_KEY)
    return saved && saved.trim() ? saved : DEFAULT_MODEL
  })
  // A saved model the API no longer offers (or cannot serve now) would send
  // the first message into an error; swap it for one that answers.
  // A model that is only out for now is used around without being forgotten.
  const modelList = useModels().data?.items
  const { use: newModel, persist } = resolveSavedModel(savedModel, modelList ?? [])
  useEffect(() => {
    if (!persist) return
    setSavedModel(newModel)
    localStorage.setItem(MODEL_STORAGE_KEY, newModel)
  }, [persist, newModel])
  // For new chats: each model keeps its own level, because each accepts its own set.
  const [efforts, setEfforts] = useState<Record<string, string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(EFFORTS_KEY) ?? '{}') as unknown
      return saved && typeof saved === 'object' ? (saved as Record<string, string>) : {}
    } catch {
      return {}
    }
  })
  const [fastModels, setFastModels] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(FAST_KEY) ?? '[]') as unknown
      return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === 'string') : []
    } catch {
      return []
    }
  })
  /** Persistent work that was turned on for the new chat on screen. */
  const [persistentIn, setPersistentIn] = useState<{ chat: string; model: string; costLimit: number } | null>(null)
  const keepEffort = useCallback((of: string, level: string) => {
    // A chat begun in this window has its own, which goes first.
    chooseIn(chat, { efforts: { ...newChat(chat)?.choices?.efforts, [of]: level } })
    setEfforts((all) => {
      const updated = { ...all, [of]: level }
      localStorage.setItem(EFFORTS_KEY, JSON.stringify(updated))
      return updated
    })
  }, [chat])
  // How dangerous tools are handled. The last choice counts, but a chat that
  // was sent as a new one in this window keeps its own, and so does an imported
  // one: that starts in Ask, whatever was chosen before.
  const [lastApprovals, setApprovals] = useState<ApprovalMode>(readApprovalMode)
  const approvals = fresh?.choices?.approvals ?? page.data?.conversation.approvals ?? client.getQueryData<{ items: Conversation[] }>(['conversations'])?.items.find((item) => item.id === id)?.approvals ?? lastApprovals
  // "/plan …" switches the mode and sends in one go, before a render.
  const approvalsNow = useRef(approvals)
  approvalsNow.current = approvals
  /** The last mode chosen on this page, and in which chat. */
  const [picked, setPicked] = useState<{ chat: string; mode: ApprovalMode } | null>(null)
  // The folder this chat works in. Null means the project's folder, and with no
  // project the whole computer; a picked folder applies to the first message too.
  const [savedWorkdir, setWorkdir] = useState<string | null>(null)
  // Chat has only the chat's own files and no commands; chosen before the first message.
  // The cloud has nothing but that.
  const kind: ChatKind = noComputer() ? 'chat' : ((id ? (page.data?.conversation ?? client.getQueryData<{ items: Conversation[] }>(['conversations'])?.items.find((item) => item.id === id))?.kind : fresh?.kind) ?? 'code')
  const workdir = kind === 'chat' ? null : id ? savedWorkdir : (fresh?.folder ?? null)
  // The front of the queue is sent one at a time; a failed send goes back and
  // waits instead of disappearing or retrying in a loop.
  const sendingQueued = useRef(new Set<string>())
  const [sendingIn, setSendingIn] = useState<Record<string, string | null>>({})
  const sending = sendingIn[chat] ?? null
  const failedQueued = useRef<string | null>(null)
  // The prompt being rewritten in place. The queue waits while it is open, so
  // a queued message cannot start a turn under the editor.
  const [editing, setEditing] = useState<{ id: string; content: string } | null>(null)
  // A spoken conversation in this chat. It follows a new chat to its own page
  // and ends when another chat is opened, a new one too.
  const [voice, setVoice] = useState(false)
  const voiceRef = useRef(voice)
  voiceRef.current = voice
  useEffect(() => () => setVoice(false), [chat])
  const away = useAway()
  const queueKey = address ?? newChatQueue(chat)
  const queued = queues[queueKey] ?? []
  /** Where this chat's queue is by now; it moves when a new chat gets its address. */
  const queueNow = useCallback(() => addressNow() ?? newChatQueue(chat), [addressNow, chat])
  const setQueued = useCallback((update: (current: QueuedMessage[]) => QueuedMessage[]) => changeQueue(queueNow(), update), [queueNow])
  useEffect(() => {
    draftNow.current = wordsFor(chat)
    setDraft(draftNow.current)
    setEditing(null)
    openChat.current = chat
    const close = composerOpened(
      chat,
      (text) => putWords((current) => joinWords(text, current)),
      (text) => putWords((current) => withoutWords(text, current)),
      putWords,
    )
    return () => {
      openChat.current = null
      close()
    }
  }, [chat, putWords])
  // Deleted somewhere else: what was written here for it goes too.
  const deleted = page.error instanceof ApiError && page.error.status === 404
  useEffect(() => {
    if (id && deleted) forgetChats(id)
  }, [id, deleted])
  // A saved chat keeps the folder in its row, a new one with what else it holds.
  useEffect(() => {
    if (!id) return
    setWorkdir(page.data?.conversation.workdir ?? null)
  }, [id, page.data?.conversation.workdir])

  // A stopped reply leaves its queue exactly where it was: waiting for Play.
  useEffect(
    () =>
      onTurnStopped(({ conversationId, draftId }) => {
        if (conversationId) {
          client.setQueryData<PromptQueuePage>(promptQueueKey(conversationId), (old) => old && { ...old, paused: old.items.length > 0 })
          void client.invalidateQueries({ queryKey: promptQueueKey(conversationId) })
        }
        const key = conversationId ?? (draftId && newChatQueue(draftId))
        // Only this window: a new chat, or a reply that failed here. A stop is
        // kept with the chat on the server, for every window.
        if (key && queueOf(key).some(isLocalRow)) pauseQueue(key, true)
      }),
    [client],
  )
  // A reply that failed (network or server) pauses its queue the same way.
  useEffect(
    () =>
      onTurnFinished((result) => {
        if (result.status !== 'error') return
        if (queueOf(result.conversationId).length) pauseQueue(result.conversationId, true)
      }),
    [],
  )
  // With nothing left to send, the pause marker has nothing to hold back.
  useEffect(() => {
    if (!queued.length && pausedQueues[queueKey]) pauseQueue(queueKey, false)
  }, [pausedQueues, queueKey, queued.length])

  // This page's turn. One in another chat, a new one too, leaves this composer free.
  const turn = turnOf(turns, address, chat) ?? null

  // A reply this window did not start (the agent was woken, another window
  // sent it, the page was reloaded) is joined from its beginning.
  const running = useJoinableReplies()
  const elsewhere = id && (!turn || turn.status === 'error') ? running.find((reply) => reply.conversationId === id)?.replyId : undefined
  useEffect(() => {
    if (id && elsewhere) void joinReply(client, id).catch(() => {})
  }, [client, id, elsewhere])

  const conversation = page.data?.conversation
  const title = conversation?.title ?? (fresh?.title || (id ? 'Chat' : 'New chat'))
  // The row of a reply being written is empty until it ends.
  const saved = useMemo(
    () =>
      (page.data?.messages ?? []).filter(
        (message) => message.role !== 'assistant' || message.interrupted || message.content.trim() !== '' || Boolean(message.activity?.length || message.tools?.length),
      ),
    [page.data?.messages],
  )
  const model = chatModel(conversation?.model ?? fresh?.model, newModel, modelList ?? [])
  const infoOf = (id: string) => modelList?.find((entry) => entry.id === id)
  // The chat's own level: two chats with one model can think differently. The
  // last choice for a model is only where a new chat starts, or one of an older computer.
  const ownEffort = conversation?.effort === undefined ? undefined : conversation.effort || DEFAULT_EFFORT
  const effort = carryEffort(ownEffort ?? fresh?.choices?.efforts[model] ?? efforts[model] ?? DEFAULT_EFFORT, infoOf(model))
  const startMode = persistentIn?.chat === chat && persistentIn.model === model ? 'persistent' : fastModels.includes(model) ? 'fast' : ''
  const ownMode = conversation ? (conversation.modelMode ?? '') : (fresh?.choices?.modelMode ?? startMode)
  const offered = infoOf(model)
  const modelMode: ModelMode | '' = !offered || (ownMode === 'fast' ? offered.fast : offered.persistent) ? ownMode : ''
  const costLimit = modelMode !== 'persistent' ? 0 : conversation ? (conversation.costLimit ?? 0) : (fresh?.choices?.costLimit ?? (persistentIn?.chat === chat ? persistentIn.costLimit : 0))
  const mine = turn !== null
  const busy = mine && turn.status !== 'error'
  const neverAuto = useNeverAuto()
  // As the picker shows it: a device that may not use Auto has Ask in its place.
  const shownMode: ApprovalMode = neverAuto && worksAlone(approvals) ? 'ask' : approvals
  const otherMode = busy ? replyModeToSay(turn.mode, shownMode, picked?.chat === chat && picked?.mode === approvals) : null
  const busyRef = useRef(busy)
  busyRef.current = busy
  const [shell, setShell] = useState<{ chat: string; command: string } | null>(null)
  // The queue lives on the server, so the agent's queue tools and the Queued
  // panel below are looking at the same ordered list.
  const serverQueue = usePromptQueue(id, busy)
  const queuePaused = Boolean(pausedQueues[queueKey] || serverQueue.data?.paused) && queued.length > 0
  const applyServerQueue = useCallback(
    (conversationId: string, page: PromptQueuePage) => {
      const { items } = page
      client.setQueryData<PromptQueuePage>(promptQueueKey(conversationId), page)
      changeQueue(conversationId, (current) => mergeQueue(items, current))
    },
    [client],
  )
  // It arrived although this window was told otherwise: its queue goes along.
  const onServer = Boolean(page.data)
  useEffect(() => {
    if (id && onServer) queueArrived(chat, id)
  }, [id, chat, onServer])
  useEffect(() => {
    if (!id || !serverQueue.data) return
    const { data } = serverQueue
    changeQueue(id, (current) => {
      const items = mergeQueue(data.items, current)
      return current.length === items.length && current.every((item, at) => item.id === items[at]?.id && item.content === items[at]?.content && item.approvals === items[at]?.approvals) ? current : items
    })
  }, [id, serverQueue.data])
  // What only this window has goes to the server, so the agent and the other
  // devices see it. Without a connection it stays here and goes when it is back.
  const placing = useRef(false)
  const unplaced = Boolean(id) && !away && queued.some(isLocalRow)
  useEffect(() => {
    if (!id || !unplaced || placing.current) return
    placing.current = true
    void (async () => {
      try {
        for (const item of queueOf(id).filter(isLocalRow)) {
          const page = await promptQueueApi.add(id, item.content, item.images, undefined, item.approvals, idOnServer(item))
          applyServerQueue(id, page)
        }
      } catch (error) {
        toast(`${error instanceof Error ? error.message : 'The connection was lost.'} The queued messages are kept here.`, 'danger')
      } finally {
        placing.current = false
      }
    })()
  }, [applyServerQueue, id, toast, unplaced])
  // A tool may have changed the queue in the final step of the reply, after the
  // last poll. Refresh once the reply is over so it can send.
  useEffect(() => {
    if (!id || busy) return
    void client.invalidateQueries({ queryKey: promptQueueKey(id) })
  }, [busy, client, id])
  // The chat the helpers belong to. A brand new chat gets one when its reply
  // starts, and its subagents appear from then on.
  const subagentChatId = conversation?.id ?? turn?.conversationId ?? address
  const ai = me?.capabilities.ai ?? true
  const goal = useGoal(client, subagentChatId, turn?.assistantMessageId ?? null)
  const [goalOpen, setGoalOpen] = useState(false)
  useEffect(() => setGoalOpen(false), [chat])
  const limitReached = me ? me.usage.limit !== null && me.usage.used >= me.usage.limit && !busy : false

  // A visible error turn also holds the queue until the person resumes it.
  useEffect(() => {
    if (turn?.status === 'error' && queued.length) pauseQueue(queueKey, true)
  }, [queueKey, queued.length, turn?.status])

  const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder
  // Saving the folder is per chat; before the chat exists it rides with the
  // first message instead. The desktop app must also open it to the tools.
  const applyWorkdir = useCallback(
    async (next: string | null) => {
      const previous = workdir
      if (id) setWorkdir(next)
      else setNewChatFolder(chat, next)
      // The desktop app opens the folder to the tools; for a new chat it must
      // happen before the first message creates the conversation.
      if (next) await desktop()?.allowWorkspace(next)
      if (!id) return
      try {
        const { conversation: updated } = await api<{ conversation: Conversation }>(`/conversations/${id}`, {
          method: 'PATCH',
          json: { workdir: next },
        })
        client.setQueryData<ConversationPage>(['conversation', id], (old) => old && { ...old, conversation: updated })
        void client.invalidateQueries({ queryKey: ['conversations'] })
      } catch (error) {
        setWorkdir(previous)
        toast(error instanceof Error ? error.message : 'Could not save the folder', 'danger')
      }
    },
    [chat, client, id, toast, workdir],
  )
  const chooseFolder = useCallback(async () => {
    const bridge = desktop()
    if (!bridge) {
      toast('Choosing a folder needs the desktop app.', 'danger')
      return
    }
    const picked = await bridge.pickFolder()
    if (picked) await applyWorkdir(picked)
  }, [applyWorkdir, toast])

  const write = useCallback((text: string) => putWords(() => text), [putWords])
  // Words that did not get through go back to the chat they were written in,
  // unless they did arrive and only the answer was lost.
  const giveBack = useCallback(
    (text: string, error: unknown, otherwise: string, to = chat, typed = text): boolean => {
      const from = newChat(to)
      if (arrived(client.getQueryData<ConversationPage>(['conversation', id ?? from?.conversationId ?? to])?.messages ?? []).includes(text)) return false
      const left = openChat.current !== to
      returnWords(to, typed)
      const why = error instanceof Error && !(error instanceof TypeError) ? error.message : otherwise
      // Another chat is on the screen, and stays there.
      if (left && from?.state === 'failed') toast(`“${from.title}” was not sent. ${why}`, 'danger', { ms: 8_000, onClick: () => go(placeOf(from)) })
      else toast(why, 'danger')
      return true
    },
    [id, chat, client, go, toast],
  )
  const pageMessages = page.data?.messages
  const queueItems = serverQueue.data?.items
  useEffect(() => {
    for (const text of arrived([...(pageMessages ?? []), ...(queueItems ?? []).map((item) => ({ clientId: item.id }))])) putWords((current) => withoutWords(text, current))
  }, [putWords, pageMessages, queueItems])

  const modeFailed = useCallback((error: unknown) => toast(error instanceof Error ? error.message : 'Could not change the mode of this chat. Choose it again.', 'danger'), [toast])

  /** The new chat these words go out in; the page moves along when it is another one. */
  const chatToSend = useCallback(
    (content: string) => {
      const to = chatFor(chat, content)
      if (to !== chat && openChat.current === chat) go(placeOf(newChat(to)!), true)
      return to
    },
    [chat, go],
  )
  const { mutate: changeModelOf } = setConversationModel

  const send = useCallback(
    async (content: string, images?: InputImage[], mode?: 'aside' | 'think' | 'goal', options?: { keepDraft?: boolean; approvals?: ApprovalMode; model?: string; effort?: string; queued?: string; to?: string }): Promise<boolean> => {
      content = content.trim()
      if (!content) return false
      failedQueued.current = null
      if (!options?.keepDraft) write('')
      const sendTo = addressNow()
      const to = options?.to ?? (sendTo ? chat : chatToSend(content))
      const sent = options?.approvals ?? approvalsNow.current
      dropHeldMode(to)
      // A queued message brings its own; without them it goes with the chat's.
      const using = settingsFor(options ?? {}, { model, effort })
      try {
        await startTurn(
          client,
          {
            ...(sendTo ? { conversationId: sendTo } : { draftId: to }),
            content,
            queued: options?.queued,
            model: using.model,
            effort: using.effort === DEFAULT_EFFORT ? undefined : using.effort,
            // A queued one may name another model; the server then looks at what the chat has.
            ...(using.model === model ? { modelMode, costLimit } : {}),
            approvals: sent,
            images,
            ...(mode === 'aside' ? { aside: true } : {}),
            ...(mode === 'think' ? { think: true } : {}),
            ...(mode === 'goal' ? { goal: true } : {}),
            ...(voiceRef.current ? { voice: true } : {}),
            // Only a new chat can choose its project and folder; an existing
            // one keeps them and changes them through the header.
            ...(!sendTo && startProject ? { projectId: startProject } : {}),
            ...(sendTo ? {} : { workdir, kind }),
          },
          {
            choices: { approvals: approvalsNow.current, efforts: { [model]: effort }, modelMode, costLimit },
            // Chosen while the message was on its way: a new chat had no id to send it to.
            onStart: (started, chosenLater) => {
              if (options?.queued && !chosenLater && (options.model !== undefined || options.effort !== undefined)) keepEffort(using.model, using.effort)
              const later = heldMode(to)
              if (later && later !== sent) pickMode(started, later, modeFailed)
              const chosen = !sendTo && newChat(to)?.model
              if (chosen && chosen !== using.model) changeModelOf({ id: started, model: chosen })
            },
          },
        )
        return true
      } catch (error) {
        // The list had the chat already: it arrived, and only the answer was lost.
        if (!sendTo && newChat(to)?.state === 'named') return true
        if (error instanceof ApiError && error.code === 'limit') void client.invalidateQueries({ queryKey: ['me'] })
        if (error instanceof ApiError && error.code === 'model') void client.invalidateQueries({ queryKey: ['models'] })
        if (options?.keepDraft) toast(error instanceof Error ? error.message : 'Could not send this message', 'danger')
        else if (!giveBack(content, error, 'Could not send this message', to, mode === 'goal' ? `/goal ${content}` : content)) return true
        // A failed reply does not let the queue run on unattended.
        const behind = sendTo ?? newChat(to)?.conversationId ?? newChatQueue(to)
        if (queueOf(behind).length) pauseQueue(behind, true)
        return false
      }
    },
    [addressNow, chat, chatToSend, changeModelOf, client, giveBack, keepEffort, model, effort, modelMode, costLimit, startProject, workdir, kind, toast, write, modeFailed],
  )

  /** A message for the queue, with what it is to be sent with on top: the person and the agent both read it there. */
  const forQueue = useCallback(
    (text: string) => joinPrompt({ model, effort: effort === DEFAULT_EFFORT ? undefined : effort, mode: neverAuto && worksAlone(approvalsNow.current) ? 'ask' : approvalsNow.current }, text),
    [model, effort, neverAuto],
  )

  const enqueue = useCallback(
    (content: string, images?: InputImage[]) => {
      const text = content.trim()
      if (!text) return
      failedQueued.current = null
      const to = addressNow()
      if (!to) {
        setQueued((current) => [...current, { id: localRow(), content: forQueue(text), images }])
        return
      }
      // The same row the agent's queue tools can see and reorder. Waiting for
      // the stored row avoids a local copy and a server row both being sent.
      void promptQueueApi
        .add(to, forQueue(text), images)
        .then((page) => applyServerQueue(to, page))
        .catch((error) => void giveBack(text, error, 'Could not queue that message'))
    },
    [addressNow, applyServerQueue, forQueue, giveBack, setQueued],
  )

  const steer = useCallback(
    async (content: string, images?: InputImage[]) => {
      const text = content.trim()
      if (!text) return
      // A reply that has not named its message yet cannot take a direction;
      // hold it for the next turn instead of losing it.
      if (!turn?.conversationId || !turn.assistantMessageId) {
        enqueue(text, images)
        return
      }
      try {
        await steerReply(client, { conversationId: turn.conversationId, replyId: turn.assistantMessageId, content: text, images })
      } catch (error) {
        // The reply ended just before the direction arrived: send it normally.
        if (error instanceof ApiError && (error.code === 'finished' || error.code === 'not_found')) {
          void send(text, images)
          return
        }
        giveBack(text, error, 'Could not steer this reply.')
      }
    },
    [client, enqueue, giveBack, send, turn],
  )

  // What the voice mode heard: a direction while a reply runs, else a message.
  // The draft being typed is not touched, unless the words could not be sent.
  const saySpoken = (text: string) => {
    if (busy) void steer(text)
    else void send(text, undefined, undefined, { keepDraft: true }).then((sent) => !sent && returnWords(chat, text))
  }

  const goOn = useCallback(async () => {
    try {
      if (id) applyServerQueue(id, await promptQueueApi.resume(id))
      pauseQueue(queueKey, false)
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'Could not go on with the queue', 'danger')
    }
  }, [applyServerQueue, id, queueKey, toast])

  // Play, or Enter with text while paused: text goes to the front of the queue
  // and the queue starts again immediately, so it reaches the agent first.
  const resumeQueue = useCallback(
    (content?: string, images?: InputImage[]) => {
      if (turn?.status === 'error') dismissTurn(turn.key)
      failedQueued.current = null
      const text = content?.trim()
      if (!text) return void goOn()
      if (!id) {
        setQueued((current) => [
          { id: localRow(), content: forQueue(text), images },
          ...current,
        ])
        pauseQueue(queueKey, false)
        return
      }
      void promptQueueApi
        .add(id, forQueue(text), images, 1)
        .then((page) => {
          applyServerQueue(id, page)
          return goOn()
        })
        .catch((error) => {
          giveBack(text, error, 'Could not queue that message')
        })
    },
    [applyServerQueue, forQueue, giveBack, goOn, id, queueKey, setQueued, turn],
  )

  const editQueued = useCallback(
    async (itemId: string, content: string): Promise<boolean> => {
      failedQueued.current = null
      const text = content.trim()
      if (!text) return false
      if (!id || isLocalRow({ id: itemId, content: '' })) {
        setQueued((current) => current.map((item) => (item.id === itemId ? { ...item, content: text, sentIn: undefined } : item)))
        return true
      }
      try {
        applyServerQueue(id, await promptQueueApi.edit(id, itemId, text))
        return true
      } catch (error) {
        // A model or effort that does not exist: the words stay open to be put right.
        void client.invalidateQueries({ queryKey: promptQueueKey(id) })
        toast(error instanceof Error ? error.message : 'Could not edit that queued message', 'danger')
        return false
      }
    },
    [applyServerQueue, client, id, setQueued, toast],
  )

  const removeQueued = useCallback(
    (itemId: string) => {
      failedQueued.current = null
      setQueued((current) => current.filter((item) => item.id !== itemId))
      if (!id || isLocalRow({ id: itemId, content: '' })) return
      void promptQueueApi
        .remove(id, itemId)
        .then((page) => applyServerQueue(id, page))
        .catch((error) => {
          void client.invalidateQueries({ queryKey: promptQueueKey(id) })
          toast(error instanceof Error ? error.message : 'Could not remove that queued message', 'danger')
        })
    },
    [applyServerQueue, client, id, setQueued, toast],
  )

  const persistOrder = useCallback(
    (items: QueuedMessage[]) => {
      setQueued(() => items)
      if (!id || items.some(isLocalRow)) return
      void promptQueueApi
        .reorder(id, items.map((item) => item.id))
        .then((page) => applyServerQueue(id, page))
        .catch((error) => {
          void client.invalidateQueries({ queryKey: promptQueueKey(id) })
          toast(error instanceof Error ? error.message : 'Could not reorder the queue', 'danger')
        })
    },
    [applyServerQueue, client, id, setQueued, toast],
  )

  const moveQueued = useCallback(
    (itemId: string, direction: -1 | 1) => {
      failedQueued.current = null
      const current = queueOf(queueKey)
      const at = current.findIndex((item) => item.id === itemId)
      const to = at + direction
      if (at < 0 || to < 0 || to >= current.length) return
      const next = [...current]
      const [item] = next.splice(at, 1)
      next.splice(to, 0, item)
      persistOrder(next)
    },
    [persistOrder, queueKey],
  )

  const reorderQueued = useCallback(
    (from: string, to: string) => {
      failedQueued.current = null
      const current = queueOf(queueKey)
      const fromIndex = current.findIndex((item) => item.id === from)
      const toIndex = current.findIndex((item) => item.id === to)
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return
      const next = [...current]
      const [item] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, item)
      persistOrder(next)
    },
    [persistOrder, queueKey],
  )

  // When the running reply ends, the front of the queue goes next. The draft
  // being typed is left alone: it is not the queued message. The server takes
  // the row out in the moment it saves the message, so whatever goes wrong the
  // row is still there, and a second window or a second try sends nothing twice.
  useEffect(() => {
    if (opening || editing || busy || turn?.status === 'error' || limitReached || !ai || !queued.length || queuePaused || sending || away || sendingQueued.current.has(chat)) return
    const next = queued[0]
    if (failedQueued.current === next.id) return
    // The server does not know it yet; it comes back with its own id.
    if (id && isLocalRow(next)) return
    const own = splitPrompt(next.content)
    const to = id ? chat : chatToSend(own.text)
    const queueOfIt = () => id ?? newChat(to)?.conversationId ?? newChatQueue(to)
    sendingQueued.current.add(to)
    setSendingIn((all) => ({ ...all, [to]: next.id }))
    const run = async () => {
      if (!id) changeQueue(queueOfIt(), (current) => current.filter((item) => item.id !== next.id))
      const sent = await send(own.text, next.images, undefined, {
        keepDraft: true,
        // In a saved chat the server gives it the mode it was queued with.
        approvals: id ? undefined : (own.mode ?? next.approvals),
        model: own.model,
        effort: own.effort,
        queued: id && next.id,
        to,
      })
      sendingQueued.current.delete(to)
      setSendingIn((all) => ({ ...all, [to]: null }))
      if (sent) return
      failedQueued.current = next.id
      if (!id) changeQueue(queueOfIt(), (current) => [{ ...next, sentIn: to }, ...current.filter((item) => item.id !== next.id)])
      pauseQueue(queueOfIt(), true)
    }
    void run()
  }, [ai, away, busy, chat, chatToSend, editing, id, limitReached, opening, queuePaused, queued, send, sending, turn?.status])

  // Editing happens on the message itself. The old answer is hidden while the
  // new one is written; the server swaps the branch when the new answer is
  // safely stored.
  const saveEdit = useCallback((target: { id: string; content: string } | null) => {
    if (!target || !id) return
    const content = target.content.trim()
    if (!content) return
    setEditing(null)
    void startTurn(client, {
      conversationId: id,
      editMessageId: target.id,
      content,
      model,
      effort: effort === DEFAULT_EFFORT ? undefined : effort,
      modelMode,
      costLimit,
      approvals,
    }).catch((error) => {
      // The save was refused: put the original text back and let the person try
      // again instead of silently keeping an edit the server never accepted.
      void client.invalidateQueries({ queryKey: ['conversation', id] })
      setEditing(target)
      toast(error instanceof Error ? error.message : 'Could not edit this message', 'danger')
    })
  }, [client, id, model, effort, modelMode, costLimit, approvals, toast])
  const submitEdit = useCallback(() => saveEdit(editing), [editing, saveEdit])

  const regenerate = useCallback(
    async (replyId?: string) => {
      if (!id) return
      try {
        await startTurn(client, {
          conversationId: id,
          regenerate: true,
          ...(replyId ? { replyId } : {}),
          model,
          effort: effort === DEFAULT_EFFORT ? undefined : effort,
          modelMode,
          costLimit,
          approvals,
        })
      } catch (error) {
        toast(error instanceof Error ? error.message : 'Could not regenerate', 'danger')
      }
    },
    [client, id, model, effort, modelMode, costLimit, approvals, toast],
  )

  const changeModel = (next: string) => {
    // The level goes along when the new model takes it.
    const level = modelList ? carryEffort(effort, infoOf(next)) : undefined
    if (level !== undefined) keepEffort(next, level)
    if (conversation && otherKind(next, model) && saved.some((message) => message.role === 'assistant')) {
      // Claude Agent keeps its own record of a chat, so the other kind goes on in a copy.
      if (busy) return toast('Wait until the reply is over, then choose the model again.')
      duplicate.mutate(
        { id: conversation.id, model: next },
        {
          onSuccess: ({ conversation: copy }) => {
            toast(`This is a copy of the chat, which goes on with ${infoOf(next)?.name ?? next}.`)
            void navigate(`/c/${copy.id}`)
          },
          onError: (error) => toast(error instanceof Error ? error.message : 'Could not copy this chat', 'danger'),
        },
      )
    } else if (conversation) setConversationModel.mutate({ id: conversation.id, model: next, effort: level })
    else {
      chooseIn(chat, { model: next, modelMode: fastModels.includes(next) ? 'fast' : '', costLimit: 0 })
      setSavedModel(next)
      localStorage.setItem(MODEL_STORAGE_KEY, next)
    }
  }

  const changeEffort = (next: string) => {
    keepEffort(model, next)
    if (conversation) setConversationModel.mutate({ id: conversation.id, model, effort: next })
  }

  const changeModelMode = (next: ModelMode | '', limit = 0) => {
    if (next !== 'persistent') {
      const kept = [...fastModels.filter((entry) => entry !== model), ...(next ? [model] : [])].slice(-50)
      setFastModels(kept)
      localStorage.setItem(FAST_KEY, JSON.stringify(kept))
    }
    if (conversation) return setConversationModel.mutate({ id: conversation.id, model, modelMode: next, costLimit: limit }, { onError: (error) => toast(error instanceof Error ? error.message : 'Could not change this', 'danger') })
    chooseIn(chat, { modelMode: next, costLimit: limit })
    setPersistentIn(next === 'persistent' ? { chat, model, costLimit: limit } : null)
  }

  const setMode = (next: ApprovalMode) => {
    const target = conversation?.id ?? turn?.conversationId ?? address
    holdMode(chat, next)
    setPicked({ chat, mode: next })
    if (target) pickMode(target, next, modeFailed)
    chooseIn(chat, { approvals: next })
    approvalsNow.current = next
    if (id && conversation?.approvals) client.setQueryData<ConversationPage>(['conversation', id], (old) => old && { ...old, conversation: { ...old.conversation, approvals: next } })
    setApprovals(next)
    writeApprovalMode(next)
  }
  /** False when the phone's owner did not confirm it. */
  const changeApprovals = async (next: ApprovalMode) => {
    const may = await mayUseMode(next)
    if (may) setMode(next)
    return may
  }

  /** /compact, /cut and /clear: what the next reply may see. */
  const changeContext = async (action: 'compact' | 'cut' | 'clear', keep?: number, focus = '') => {
    const target = conversation?.id ?? id
    if (!target) {
      toast('Send a message first — this chat has no context yet.')
      return
    }
    if (busy) {
      toast('Wait for the current reply to finish.')
      return
    }
    if (action === 'compact') toast(focus ? 'Compacting with your instructions…' : 'Compacting…')
    try {
      const result = await api<{ summarized?: number; cut?: number; kept?: number }>(`/conversations/${target}/context`, {
        method: 'POST',
        json: { action, ...(keep === undefined ? {} : { keep }), ...(focus ? { focus } : {}) },
      })
      if (action === 'compact') {
        toast(result.summarized ? `Compacted ${result.summarized} messages. The chat goes on from the summary.` : 'Nothing to compact yet.')
      } else if (action === 'cut') {
        toast(result.cut ? `Cut ${result.cut} messages; the last ${result.kept} stay in the context.` : 'Nothing to cut — the context is already this short.')
      } else {
        toast('Context cleared. read_history can still read the earlier messages.')
      }
      void client.invalidateQueries({ queryKey: ['conversation', target] })
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not change the context', 'danger')
    }
  }

  // What the thread shows: the saved messages, plus the turn in flight. A retry
  // or edit hides the old branch at once, so the chat looks like a first attempt
  // while the replacement is written.
  // The new words of an edited question are saved only with the answer to them.
  const replacedIds = turn?.replacedIds
  const edited = turn?.editMessageId ? turn.userMessage : null
  const messages: Message[] = useMemo(() => {
    const kept = replacedIds?.length ? saved.filter((message) => !replacedIds.includes(message.id)) : saved
    return edited ? kept.map((message) => (message.id === edited.id ? { ...message, content: edited.content } : message)) : kept
  }, [saved, replacedIds, edited])
  const waitsForAnswer = !mine && isUnanswered(messages)
  const pendingUser = mine && turn?.userMessage && !messages.some((m) => m.id === turn.userMessage!.id || (m.clientId && m.clientId === turn.userMessage!.clientId)) ? turn.userMessage : null
  const lastSavedAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
  const copyLastAnswer = async () => {
    const content = lastSavedAssistant?.content.trim()
    if (!content) {
      toast('There is no saved answer to copy yet.')
      return
    }
    try {
      await navigator.clipboard.writeText(content)
      toast('Copied the last answer.')
    } catch {
      toast('Could not copy the answer.', 'danger')
    }
  }
  // A reply or a helper that ends may have changed files.
  const fileChanges = useCheckpoints(id, `${busy}:${saved.length}`)
  // Kept while nothing changed: the drawn rows depend on it.
  const changedBy = useMemo(() => new Map((fileChanges.data?.messages ?? []).map((entry) => [entry.messageId, entry])), [fileChanges.data])
  const undoLast = async () => {
    if (busy) {
      toast('Stop the reply or wait for it, then undo.')
      return
    }
    const list = id ? (await fileChanges.refetch()).data : undefined
    const last = lastUndoable(list?.messages ?? [])
    if (last) setUndoing(last.messageId)
    else if (list?.offline) toast('Undo needs the Sir Code desktop app.', 'danger')
    else {
      const unkept = list?.messages.findLast((entry) => entry.unkept)?.unkept
      toast(unkept ? UNKEPT[unkept] : 'No reply here has file changes to undo.', 'neutral', { ms: 5_000 })
    }
  }
  const retryLastAnswer = () => {
    if (busy) {
      toast('Wait for the current reply to finish.')
      return
    }
    if (!ai) {
      toast('Add an API key before retrying.', 'danger')
      return
    }
    if (id && waitsForAnswer) return void regenerate()
    if (!id || !lastSavedAssistant) {
      toast('There is no answer to retry yet.')
      return
    }
    void regenerate(lastSavedAssistant.id)
  }
  const exportConversation = () => {
    if (conversation) openExport([conversation])
    else toast('Send a message first — this chat has no export yet.')
  }
  const finishGoal = async (chatId: string) => {
    try {
      await endGoal(client, chatId)
      toast('Goal ended.')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not end the goal', 'danger')
    }
  }
  const changeGoal = async (arg: string) => {
    const wanted = goalCommand(arg)
    if ('error' in wanted) return
    const target = subagentChatId
    if (wanted.action === 'set') {
      if (!busy) return void send(wanted.condition, undefined, 'goal')
      try {
        // A chat that is not on the server yet cannot take one.
        if (!target) throw new Error('This chat is just starting. Send the goal again in a moment.')
        await setGoal(client, target, wanted.condition)
        toast('Goal set. The reply that runs works on it.')
      } catch (error) {
        giveBack(wanted.condition, error, 'Could not set the goal', chat, `/goal ${wanted.condition}`)
      }
      return
    }
    const found = target ? await loadGoal(client, target).catch(() => goal) : null
    if (wanted.action === 'end') return isLive(found) ? finishGoal(found.conversationId) : toast('This chat has no goal.')
    if (isLive(found)) setGoalOpen(true)
    else toast(found ? `${goalLine(found, Date.now())}${found.reason ? `. ${found.reason}` : ''}` : 'This chat has no goal. Set one with /goal and what should be true.')
  }
  const stopReply = () => {
    if ((!busy || !turn) && goal?.status === 'active') {
      void stopGoal(client, goal.conversationId)
        .then((said) => said && toast(said))
        .catch((error: unknown) => toast(error instanceof Error ? error.message : 'Could not stop', 'danger'))
      return
    }
    if (!busy || !turn) {
      toast('No reply is running.')
      return
    }
    void turn.stop()
    toast('Stopping the reply…')
  }
  const continueAnswer = () => {
    if (busy) {
      toast('Wait for the current reply to finish.')
      return
    }
    if (!ai) {
      toast('Add an API key before continuing.', 'danger')
      return
    }
    if (!id || !lastSavedAssistant) {
      toast('There is no answer to continue yet.')
      return
    }
    void send('Continue')
  }
  const renameCurrent = (title: string) => {
    const target = conversation?.id ?? id
    if (!target) {
      toast('Send a message first — this chat has no title yet.')
      return
    }
    const next = title.trim().slice(0, 80)
    if (!next) {
      toast('Usage: /rename <title>', 'danger')
      return
    }
    renameConversation.mutate(
      { id: target, title: next },
      {
        onSuccess: () => toast(`Renamed to “${next}”`),
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not rename this chat', 'danger'),
      },
    )
  }
  const rememberFact = async (input: string) => {
    const colon = input.indexOf(':')
    const topic = colon > 0 ? input.slice(0, colon).trim().slice(0, 60) : ''
    const value = colon > 0 ? input.slice(colon + 1).trim().slice(0, 800) : ''
    if (!topic || !value) {
      toast('Usage: /remember <topic>: <value>', 'danger')
      return
    }
    await saveFact(topic, value)
  }
  const { data: settings } = useSettings()
  const saveSettings = useSaveSettings()
  const saveFact = async (topic: string, value: string) => {
    try {
      await api('/memory/facts', { method: 'POST', json: { topic, value } })
      void client.invalidateQueries({ queryKey: ['memory'] })
      toast(`Remembered “${topic}”.`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not save this fact', 'danger')
    }
  }
  const changeAutocompact = async (arg: string) => {
    if (byComputer() && arg) return toast(ON_COMPUTER, 'danger')
    if (!arg) {
      const now = settings?.compactTokens ?? DEFAULT_COMPACT_TOKENS
      toast(now >= MAX_COMPACT_TOKENS ? 'Chats use the model’s whole context. Set a size with /autocompact 100k.' : `Chats compact at ${compactLabel(now)} tokens. ${byComputer() ? 'It is set on your computer.' : 'Change it with /autocompact 400k, or off.'}`)
      return
    }
    const size = parseCompactSize(arg)
    if (size === null) {
      toast(`Use a size from ${compactLabel(MIN_COMPACT_TOKENS)} to ${compactLabel(MAX_COMPACT_TOKENS)}, like /autocompact 400k, or off.`, 'danger')
      return
    }
    try {
      await saveSettings.mutateAsync({ compactTokens: size })
      void client.invalidateQueries({ queryKey: ['conversation'] })
      toast(size === MAX_COMPACT_TOKENS ? 'Chats now use the model’s whole context before compacting.' : `Every chat now compacts at ${compactLabel(size)} tokens.`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not save this size', 'danger')
    }
  }
  // "!": run the command, then hand what it printed to the agent as a message.
  const runShell = async (command: string) => {
    if (kind === 'chat') return toast('This chat is in Chat mode, without commands. Start a new chat in Code mode for them.', 'danger')
    const running = { chat, command }
    setShell(running)
    try {
      const { output } = await api<{ output: string; failed: boolean }>('/shell', {
        method: 'POST',
        json: { command, conversationId: addressNow(), projectId: startProject, workdir },
      })
      const text = shellMessage(command, output, MAX_MESSAGE_CHARS)
      // Another chat was opened meanwhile: wait in this one's queue, and never
      // pull the person back into a chat that did not exist yet.
      if (openChat.current !== chat) {
        if (addressNow()) enqueue(text)
        else toast('The command finished, but its new chat was left before it could be sent.')
      } else if (busyRef.current) enqueue(text)
      else await send(text, undefined, undefined, { keepDraft: true })
    } catch (error) {
      returnWords(chat, `!${command}`)
      toast(error instanceof Error ? error.message : 'Could not run that command', 'danger')
    } finally {
      setShell((now) => (now === running ? null : now))
    }
  }
  const written = writtenMessages(messages)
  const lastUser = written.at(-1)
  const empty = !id && messages.length === 0 && !mine
  // Commands leave a line where they were run, in with the messages.
  const marks = page.data?.marks
  const timeline = useMemo(
    () =>
      [
        ...messages.map((message) => ({ kind: 'message' as const, at: message.createdAt, message })),
        ...(marks ?? []).map((mark) => ({ kind: 'mark' as const, at: mark.createdAt, mark })),
      ].sort((a, b) => a.at - b.at),
    [messages, marks],
  )
  // A long chat opens on its newest messages; the older ones are drawn right
  // after, a few at a time, so the page answers meanwhile.
  const targetMessage = params.get('m')
  const [opened, setOpened] = useState<{ id?: string; waiting: number } | null>(null)
  // How many of the oldest rows are still to come. New rows never change it.
  const waiting = targetMessage ? 0 : opened && opened.id === id ? opened.waiting : Math.max(0, timeline.length - OPENING_ROWS)
  const loaded = !id || Boolean(page.data)
  useEffect(() => {
    if (!loaded) return
    if (waiting) startTransition(() => setOpened({ id, waiting: Math.max(0, waiting - OPENING_ROWS) }))
    else setOpened((now) => (now && now.id === id && !now.waiting ? now : { id, waiting: 0 }))
  }, [id, loaded, waiting])

  // Follow the reply as it streams, unless the reader has scrolled up.
  const scroller = useRef<HTMLDivElement>(null)
  const follower = useRef<Follower>(null!)
  follower.current ??= new Follower()
  const [atBottom, setAtBottom] = useState(true)
  /** The search result that was opened, until the reader does something. */
  const sought = useRef<HTMLElement | null>(null)
  const follow = useCallback(() => {
    if (sought.current?.isConnected) sought.current.scrollIntoView({ block: 'center' })
    else setAtBottom(follower.current.follow())
  }, [])
  const onScroll = () => setAtBottom(follower.current.scrolled())
  const onClickCapture = ({ target }: { target: EventTarget }) => {
    // Unfolding can move the end out of sight, folding can bring it back.
    if (follower.current.clicked(target as Element)) requestAnimationFrame(() => setAtBottom(follower.current.near()))
  }
  const scrollToLatest = () => {
    const el = scroller.current
    if (!el) return
    follower.current.restart()
    setAtBottom(true)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }
  useEffect(() => {
    follower.current.restart()
    setAtBottom(true)
  }, [chat])
  useEffect(() => {
    if (pendingUser) follower.current.release()
  }, [pendingUser?.id])
  useEffect(() => {
    follower.current.scroller = scroller.current
    follow()
  }, [follow, messages.length, pendingUser, turn?.text, id, waiting])
  // A long text gets its format a moment after it is there; the newest lines stay in sight.
  useEffect(() => onFormatted(follow), [follow])
  // The keyboard of a phone takes half the chat away.
  useEffect(() => {
    const el = scroller.current
    if (!phone || !el) return
    const observer = new ResizeObserver(follow)
    observer.observe(el)
    return () => observer.disconnect()
  }, [follow, phone, id, page.isLoading])

  // A search result opens /c/:id?m=:messageId. Wait for the saved messages,
  // then bring that one into view and mark it briefly.
  useEffect(() => {
    if (!targetMessage || !page.data) return
    follower.current.stick = false
    const frame = window.requestAnimationFrame(() => {
      const element = document.getElementById(`message-${targetMessage}`)
      if (!element) return
      readerActs()
      element.scrollIntoView({ behavior: 'smooth', block: 'center' })
      // Long texts above it may still get their format, and would push it away.
      sought.current = element
      setHighlightMessage(targetMessage)
    })
    const leave = () => {
      sought.current = null
      for (const act of ACTS) window.removeEventListener(act, leave)
    }
    for (const act of ACTS) window.addEventListener(act, leave, { passive: true })
    const settled = window.setTimeout(leave, 15_000)
    const timer = window.setTimeout(() => setHighlightMessage(null), 2600)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      window.clearTimeout(settled)
      leave()
    }
  }, [page.data, targetMessage])

  const importedAt = page.data?.conversation.importedAt ?? 0
  // Kept between renders: typing and every piece of a running reply render this
  // page again, and a long chat must not be drawn again each time.
  const rows = useMemo(
    () =>
      timeline.slice(waiting).map((item) =>
        item.kind === 'mark' ? (
          <CommandLine key={item.mark.id} text={item.mark.text} />
        ) : (
          <div
            key={item.message.id}
            id={`message-${item.message.id}`}
            className={cx(
              'scroll-mt-6 rounded-[16px] transition-[box-shadow,background-color] duration-500',
              highlightMessage === item.message.id && 'bg-accent-soft/60 ring-2 ring-accent/30 ring-offset-4 ring-offset-bg',
            )}
          >
            {isNotice(item.message) ? (
              <TaskNoticeCard message={item.message} />
            ) : item.message.role === 'user' ? (
              <UserMessage
                content={item.message.content}
                dim={item.message.aside}
                // Also below an error, which may ask for just that.
                onEdit={messageActions(item.message).includes('edit') && !busy && !away && !editing ? () => setEditing({ id: item.message.id, content: item.message.content }) : undefined}
                editing={editing?.id === item.message.id}
                editValue={editing?.content}
                onEditChange={(value) => setEditing({ id: item.message.id, content: value })}
                onEditSave={submitEdit}
                onEditCancel={() => setEditing(null)}
                editBusy={busy}
              />
            ) : (
              <LetterIcons.Provider value={item.message.createdAt < importedAt}>
                <AssistantMessage
                  content={item.message.content}
                  reasoning={item.message.reasoning}
                  tools={item.message.tools}
                  activity={item.message.activity}
                  durationMs={item.message.durationMs}
                  usage={item.message.usage}
                  cost={item.message.cost}
                  speed={item.message.speed}
                  model={item.message.model}
                  interrupted={item.message.interrupted}
                  unfinished={item.message.unfinished}
                  dim={item.message.aside}
                  fileChanges={changedBy.has(item.message.id) ? <FileChanges entry={changedBy.get(item.message.id)!} disabled={busy} onOpen={setUndoing} /> : item.message.filesChanged ? <ChangedElsewhere files={item.message.filesChanged} /> : null}
                  onRegenerate={item.message.id === lastSavedAssistant?.id && !waitsForAnswer && !mine && ai && !away ? () => void regenerate(item.message.id) : undefined}
                  onContinue={
                    item.message.interrupted && item.message.id === lastSavedAssistant?.id && !waitsForAnswer && !mine && ai && !away
                      ? () => void send('Continue')
                      : undefined
                  }
                />
              </LetterIcons.Provider>
            )}
          </div>
        ),
      ),
    [timeline, waiting, highlightMessage, mine, away, editing, submitEdit, busy, lastSavedAssistant?.id, waitsForAnswer, ai, regenerate, send, changedBy, importedAt],
  )

  const projectId = id ? conversation?.projectId : startProject
  const { project, gone: projectGone } = useProject(projectId)

  if ((id && page.isLoading) || (opening && asking)) {
    return (
      <>
        <PhoneBar />
        <div className="grid flex-1 place-items-center">
          <Spinner />
        </div>
      </>
    )
  }
  // A failed refresh of a chat that is already on screen leaves it there.
  if (id && page.error && !deleted && !page.data && isPhone()) {
    return (
      <>
        <PhoneBar />
        <div className="grid flex-1 place-items-center p-6 text-center">
          <div>
            <p className="text-[15px] font-medium">This chat is not on this phone yet.</p>
            <p className="mt-1 text-[13.5px] text-muted">It opens as soon as {inPhone() ? 'the agent on this phone is ready' : noComputer() ? 'the service is reached' : 'your computer is connected'}.</p>
          </div>
        </div>
      </>
    )
  }
  if (id && page.error && (deleted || !page.data)) {
    return (
      <>
        <PhoneBar />
        <div className="grid flex-1 place-items-center p-6 text-center">
          <div>
            <p className="text-[15px] font-medium">{deleted ? 'This chat is not here any more.' : 'This chat could not be loaded.'}</p>
            {!deleted && <p className="mt-1 text-[13px] text-muted">{page.error.message}</p>}
            <button type="button" onClick={() => (deleted ? navigate('/') : void page.refetch())} className="mt-2 text-[13.5px] text-muted underline underline-offset-2 hover:text-fg">
              {deleted ? 'Start a new one' : 'Try again'}
            </button>
          </div>
        </div>
      </>
    )
  }

  // A project without a folder does not narrow anything. Until it is known, assume it has one.
  const inProjectFolder = project ? Boolean(project.path) : !projectGone && Boolean(projectId)
  const folderLabel = inPhone() ? 'On this phone' : noComputer() ? 'In the cloud' : kind === 'chat' ? 'Chat mode' : workdir ? folderName(workdir) : inProjectFolder ? 'Project folder' : 'Whole PC'
  const usageMeter = id && <ChatUsage key={id} id={id} streaming={busy} version={`${saved.length}:${page.data?.marks?.length ?? 0}`} onExplain={() => setUsageOpen(true)} />
  const screen = (
    <div className="flex min-h-0 flex-1 flex-col">
      {phone ? (
        <PhoneBar aside={usageMeter}>
          <PhoneTitle
            title={title}
            folder={project ? (workdir ? `${project.name} · ${folderLabel}` : project.name) : folderLabel}
            project={id ? project : undefined}
            onChoose={kind === 'code' && desktop() ? () => void chooseFolder() : undefined}
            onClear={workdir && !isPhone() ? () => void applyWorkdir(null) : undefined}
          />
        </PhoneBar>
      ) : (
        <header className="@container relative z-30 flex h-11 shrink-0 items-center border-b border-line/70">
          {/* Lined up with the messages; the usage meter sits outside it, in the corner. */}
          <div className="ml-[max(0px,calc((100%-760px)/2))] flex max-w-[760px] min-w-0 flex-1 items-center gap-2 px-4 md:px-6">
            <h1
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg/80"
              title={title}
            >
              {title}
            </h1>
            {id && project && (
              <Link
                to={`/projects/${project.id}`}
                title={`Open the project ${project.name}`}
                className="inline-flex h-7 max-w-[min(180px,26cqw)] shrink-0 items-center rounded-control px-2 text-[11.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <span className="truncate">{project.name}</span>
              </Link>
            )}
            {kind === 'chat' && id && (
              <span title="Questions, files, pages and pictures, without commands and with only this chat's own files" className="inline-flex h-7 shrink-0 items-center gap-1.5 px-2 text-[11.5px] text-faint">
                <MessageCircle className="size-3.5 shrink-0" />
                Chat mode
              </span>
            )}
            {kind === 'code' && !isPhone() && <button
              type="button"
              onClick={() => void chooseFolder()}
              title={
                workdir
                  ? `Working folder: ${workdir}`
                  : inProjectFolder
                    ? "Working in this chat's project folder — click to choose another"
                    : 'No folder set: this chat may use the whole computer — click to choose one'
              }
              className="inline-flex h-7 max-w-[min(220px,30cqw)] shrink-0 items-center gap-1.5 rounded-control border border-line px-2 text-[11.5px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <Folder className="size-3.5 shrink-0" />
              <span className="truncate">{folderLabel}</span>
            </button>}
            {workdir && !isPhone() && (
              <button
                type="button"
                onClick={() => void applyWorkdir(null)}
                aria-label="Clear the working folder"
                title={inProjectFolder ? "Clear the folder: use this chat's project folder" : 'Clear the folder: this chat may use the whole computer'}
                className="grid size-7 shrink-0 place-items-center rounded-control text-faint transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <X className="size-3.5" />
              </button>
            )}
            <AppsPanelButton />
          </div>
          {usageMeter}
        </header>
      )}
      <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} onClickCapture={onClickCapture} className="scrollbar-thin h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-[760px] px-4 pb-6 pt-6 max-md:pt-4 md:px-6">
          {empty ? (
            ai ? (
              <EmptyState kind={kind} onKind={(next) => setNewChatKind(chat, next)} onPick={(text) => void send(text)} disabled={limitReached || away} />
            ) : (
              <SetupCard />
            )
          ) : (
            <div className="space-y-6">
              {rows}
              {waitsForAnswer && ai && !away && !editing && !elsewhere && (
                <div className="flex justify-end">
                  <button type="button" onClick={() => void regenerate()} className="flex h-7 items-center gap-1 rounded-[8px] px-2 text-[12px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg max-md:h-11">
                    <RefreshCw className="size-3" />
                    Get an answer
                  </button>
                </div>
              )}
              {pendingUser && <UserMessage key={pendingUser.id} content={pendingUser.content} dim={turn?.aside} />}
              {mine && turn && (
                <AssistantMessage
                  key={turn.assistantMessageId ?? 'pending'}
                  content={turn.text}
                  activity={turn.activity}
                  startedAt={turn.startedAt}
                  tools={turn.tools}
                  streaming={turn.status !== 'error'}
                  replyId={turn.approval ? null : turn.assistantMessageId}
                  dim={turn.aside}
                  error={turn.status === 'error' ? turn.error : null}
                  onGoOn={turn.errorCode === 'time_over' || turn.errorCode === 'cost_limit' ? () => void send('Continue') : undefined}
                  onRetry={() => {
                    const { editMessageId, saved: stands, userMessage } = turn
                    dismissTurn(turn.key)
                    // An edit that came to nothing is not in the chat: it goes out again.
                    if (editMessageId && userMessage && !stands) saveEdit({ id: editMessageId, content: userMessage.content })
                    else void regenerate()
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>
      {!atBottom && !empty && (
        <button
          type="button"
          onClick={scrollToLatest}
          aria-label="Jump to the latest messages"
          className="absolute bottom-4 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-muted shadow-pop transition-[color,background-color,transform] hover:bg-surface-2 hover:text-fg active:scale-[0.98]"
        >
          <ArrowDown className="size-3.5" />
          Latest
        </button>
      )}
      </div>

      <div className="phone-dock mx-auto w-full max-w-[760px] px-4 pb-4 md:px-6 md:pb-6">
        <div className="phone-dock-cards">
        {otherMode && <ReplyMode mode={otherMode} onChange={() => void changeApprovals(shownMode)} />}
        {busy && turn?.persistent && <PersistentStatus state={turn.persistent} waiting={Boolean(turn.approval || turn.questions || turn.secret || turn.plan)} />}
        {mine && turn?.todos && <TodoCard todos={turn.todos} />}
        {mine && turn?.approval && (
          <ApprovalCard
              key={turn.approval.id}
            approval={turn.approval}
            onDecide={async (decision) => {
              if (await mayApprove(decision, turn.approval!.tool)) await decideApproval(turn.approval!.id, decision)
            }}
          />
        )}
        {mine && turn?.questions && (
          <QuestionCard
            key={turn.questions.id}
            request={turn.questions}
            onAnswer={(answers) => answerQuestions(turn.questions!.id, answers)}
          />
        )}
        {mine && turn?.secret && <SecretCard key={turn.secret.id} request={turn.secret} onDone={() => closeSecret(turn.secret!.id)} />}
        {mine && turn?.plan && (
          <PlanCard
            key={turn.plan.id}
            request={turn.plan}
            onDecide={async (decision, feedback) => {
              if (!(await mayUseMode(decision))) return
              await decidePlan(turn.plan!.id, decision, feedback)
              // The next messages follow the choice too.
              if (decision !== 'keep') setMode(decision)
            }}
          />
        )}
        {goal && isLive(goal) && <GoalBar goal={goal} open={goalOpen} onOpen={setGoalOpen} onEnd={() => finishGoal(goal.conversationId)} />}
        <SubagentBar conversationId={subagentChatId} busy={busy} />
        <MessageQueue
          items={queued.filter((item) => item.id !== sending)}
          busy={busy}
          paused={queuePaused}
          onResume={() => resumeQueue()}
          onEdit={editQueued}
          onRemove={removeQueued}
          onMove={moveQueued}
          onReorder={reorderQueued}
        />
        </div>
        {!ai && !empty ? (
          <Notice>
            {byComputer() ? 'Add a model API key on your computer to continue.' : 'Add a model API key to continue.'}{' '}
            {!byComputer() && (
              <Link to="/settings?tab=providers" className="font-medium text-fg underline underline-offset-2">
                Open settings
              </Link>
            )}
          </Notice>
        ) : limitReached && me ? (
          <Notice>
            You have used today&apos;s {me.usage.limit} replies. More {untilLabel(me.usage.resetsAt)}.
          </Notice>
        ) : (
          <>
          {empty && <ProjectPicker value={startProject} />}
          <Composer
            value={draft}
            onChange={write}
            conversationId={id}
            workdir={workdir}
            kind={kind}
            projectId={startProject}
            onSend={(text, images) => {
              if (!busy && queuePaused) {
                resumeQueue(text ?? draft, images)
                return
              }
              void send(text ?? draft, images)
            }}
            queuePaused={queuePaused}
            onQueue={enqueue}
            onSteer={steer}
            onStop={() => (busy ? void turn?.stop() : stopReply())}
            busy={busy}
            judging={!busy && goal?.judging === true}
            disabled={!ai || away}
            placeholder={away ? (inPhone() ? 'The agent on this phone stopped' : noComputer() ? 'You can write when the service is reached again' : 'You can write when your computer is back') : ai ? `Message ${BRAND}` : 'Add an API key to start chatting'}
            autoFocus={!phone}
            model={model}
            onModelChange={changeModel}
            effort={effort}
            onEffortChange={changeEffort}
            modelMode={modelMode}
            costLimit={costLimit}
            onModelModeChange={changeModelMode}
            approvals={approvals}
            onApprovalsChange={changeApprovals}
            onCommand={(name, arg) => {
              if (name === 'compact') void changeContext('compact', undefined, arg)
              else if (name === 'clear') void changeContext('clear')
              else if (name === 'goal') void changeGoal(arg)
              else if (name === 'autocompact') void changeAutocompact(arg)
              else if (name === 'usage') setUsageOpen(true)
              else if (name === 'cut') void changeContext('cut', Number(arg))
              else if (name === 'retry') retryLastAnswer()
              else if (name === 'undo') void undoLast()
              else if (name === 'copy') void copyLastAnswer()
              else if (name === 'export') exportConversation()
              else if (name === 'new') navigate('/')
              else if (name === 'stop') stopReply()
              else if (name === 'continue') continueAnswer()
              else if (name === 'rename') renameCurrent(arg)
              else if (name === 'remember') void rememberFact(arg)
              else if (name === 'memory') openProjectMemory(id ? { conversationId: id } : { projectId: startProject, folder: workdir })
              else if (name === 'init') busy ? enqueue(initPrompt(arg)) : void send(initPrompt(arg))
              else if (name === 'theme') {
                const mode = arg.toLowerCase()
                if (!arg) navigate('/settings?tab=general')
                else if (mode === 'light' || mode === 'dark' || mode === 'system') {
                  writeTheme(mode)
                  toast(`Theme set to ${mode}.`)
                } else toast('Use /theme light, dark or system.', 'danger')
              }
            }}
            onBtw={(text) => void send(text, undefined, 'aside')}
            onThink={(text) => void send(text, undefined, 'think')}
            onVoiceMode={() => setVoice(true)}
            voiceBar={voice && <VoiceMode chat={chat} title={conversation?.title ?? ''} turn={turn} messages={saved} onSay={saySpoken} onStopReply={() => turn?.stop()} onEnd={() => setVoice(false)} />}
            draftOf={chat}
            chatId={conversation?.id ?? id}
            onCompact={() => changeContext('compact')}
            history={written.map((message) => typedText(message.content))}
            onEditLast={lastUser && !busy && !away && !editing ? () => setEditing({ id: lastUser.id, content: lastUser.content }) : undefined}
            onShell={(command) => void runShell(command)}
            shellRunning={shell?.chat === chat ? shell.command : null}
            onRemember={(topic, value) => void saveFact(topic, value)}
          />
          </>
        )}
      </div>
      <QuoteSelection />
      <AttachmentPreview />
      <UndoDialog chatId={id} messageId={undoing} onClose={closeUndo} />
      <UsageDialog open={usageOpen} onClose={closeUsage} chatId={conversation?.id ?? id} model={model} onContext={(action) => void changeContext(action)} onModel={changeModel} onEffort={changeEffort} />
    </div>
  )
  // Paths in the messages are read from the folder the chat works in.
  return (
    <FileBase.Provider value={kind === 'chat' ? chatPlace(id ?? chat) : (workdir ?? project?.path ?? null)}>
      <FileChat.Provider value={id ?? chat}>{screen}</FileChat.Provider>
    </FileBase.Provider>
  )
}

/** The chat's name and place in the phone's bar; a tap offers its project and what can be done about the folder. */
function PhoneTitle({ title, folder, project, onChoose, onClear }: { title: string; folder: string; project?: Project; onChoose?: () => void; onClear?: () => void }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const run = (action: () => void) => () => {
    close()
    action()
  }
  const text = (
    <>
      <span className="block truncate text-[15px] font-medium leading-5">{title}</span>
      <span className="flex items-center gap-1 text-[12px] leading-4 text-faint">
        <Folder className="size-3 shrink-0" />
        <span className="truncate">{folder}</span>
      </span>
    </>
  )
  if (!onChoose && !onClear && !project) return <h1>{text}</h1>
  return (
    <h1>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="menu" className="block w-full text-left">
        {text}
      </button>
      <Popover open={open} onClose={close} role="menu" aria-label="Project and folder" className="">
        {project && (
          <button type="button" role="menuitem" onClick={run(() => navigate(`/projects/${project.id}`))} className="flex items-center text-left">
            <FolderOpen className="size-4" />
            Open the project
          </button>
        )}
        {onChoose && (
          <button type="button" role="menuitem" onClick={run(onChoose)} className="flex items-center text-left">
            <Folder className="size-4" />
            Choose another folder
          </button>
        )}
        {onClear && (
          <button type="button" role="menuitem" onClick={run(onClear)} className="flex items-center text-left">
            <X className="size-4" />
            Stop using this folder
          </button>
        )}
      </Popover>
    </h1>
  )
}

/** A command's trace: a quiet rule with what it did to the context. */
function CommandLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-3 py-1 text-[11.5px] tabular-nums text-faint" role="separator" aria-label={text}>
      <span className="h-px flex-1 bg-line" />
      <span className="min-w-0 break-words text-center font-mono">{text}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-control bg-surface-2 px-4 py-3 text-center text-[13.5px] text-muted">{children}</p>
}

const KINDS = [
  { id: 'chat', label: 'Chat', Icon: MessageCircle, description: 'Questions, research, files and pictures. No commands, and only the files of this chat.' },
  { id: 'code', label: 'Code', Icon: CodeXml, description: 'Works in your folder, with commands and everything on this computer.' },
] as const

/** Chat or Code, until the first message is sent. */
function KindPicker({ kind, onKind }: { kind: ChatKind; onKind: (kind: ChatKind) => void }) {
  return (
    <>
      <div role="radiogroup" aria-label="What this chat is for" className="mt-5 inline-flex rounded-control border border-line bg-surface-2/60 p-0.5">
        {KINDS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={kind === id}
            onClick={() => onKind(id)}
            className={cx(
              'inline-flex h-8 min-w-24 items-center justify-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium transition-colors pointer-coarse:h-10',
              kind === id ? 'bg-surface text-fg shadow-[0_1px_2px_rgb(27_26_23/0.12)] ring-1 ring-line-strong' : 'text-muted hover:text-fg',
            )}
          >
            <Icon className="size-3.5" />
            {label}
          </button>
        ))}
      </div>
      <p className="mt-2.5 max-w-[440px] text-balance text-[13px] leading-relaxed text-muted">{KINDS.find(({ id }) => id === kind)!.description}</p>
    </>
  )
}

function EmptyState({ kind, onKind, onPick, disabled }: { kind: ChatKind; onKind: (kind: ChatKind) => void; onPick: (text: string) => void; disabled: boolean }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      className="phone-start flex min-h-[calc(100dvh-14rem-var(--bar,0px))] flex-col items-center justify-center pb-12 text-center"
    >
      <Mark size={34} className="mb-5 rounded-[10px]" />
      <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-faint">Start a conversation</p>
      <h1 className="mt-2 text-balance text-[28px] font-semibold tracking-[-0.02em] md:text-[32px]">What can I help with?</h1>
      {noComputer() ? <p className="mt-4 max-w-[440px] text-balance text-[13px] leading-relaxed text-muted">Questions, research, calculations, charts, documents and pictures. Python runs on this phone.</p> : <KindPicker kind={kind} onKind={onKind} />}
      <ul className="mt-6 grid w-full gap-2 sm:grid-cols-2">
        {SUGGESTIONS.map((text) => (
          <li key={text}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPick(text)}
              className="group flex h-full w-full items-start justify-between gap-3 rounded-card border border-line bg-surface/75 px-4 py-3 text-left text-[13.5px] leading-snug text-muted shadow-[0_1px_1px_rgb(27_26_23/0.03)] transition-[border-color,color,background-color] hover:border-line-strong hover:bg-surface hover:text-fg disabled:opacity-50"
            >
              <span>{text}</span>
              <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-faint transition-colors group-hover:text-accent" />
            </button>
          </li>
        ))}
      </ul>
    </motion.div>
  )
}

/** Shown to everyone until the server has an API key. The key itself never comes here. */
function SetupCard() {
  if (byComputer()) {
    return (
      <div className="flex min-h-[52vh] flex-col items-center justify-end pb-8 text-center">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em]">No model yet</h1>
        <p className="mt-2 max-w-sm text-[14px] leading-relaxed text-muted">Add an API key on your computer, in Settings → AI providers. Keys stay there.</p>
      </div>
    )
  }
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }} className="flex min-h-[52vh] flex-col items-center justify-end pb-8 text-center">
      <div className="grid size-12 place-items-center rounded-card bg-surface shadow-card">
        <KeyRound className="size-5 text-muted" />
      </div>
      <h1 className="mt-5 text-[22px] font-semibold tracking-[-0.02em]">Connect a model API</h1>
      <p className="mt-2 max-w-sm text-[14px] leading-relaxed text-muted">
        {noComputer() ? (
          <>Add an API key or sign in with OpenCode, and {BRAND} starts answering.</>
        ) : (
          <>
            Add an API key in Settings → AI providers, or set{' '}
            <code className="rounded-[6px] bg-surface-2 px-1.5 py-0.5 font-mono text-[12.5px] text-fg">OPENAI_API_KEY</code>, and {BRAND} starts answering.
          </>
        )}
      </p>
      <Link
        to="/settings?tab=providers"
        className="mt-6 inline-flex h-10 items-center gap-1.5 rounded-control bg-fg px-4 text-[14px] font-medium text-bg transition-colors hover:bg-fg/90"
      >
        Open AI providers
        <ArrowUpRight className="size-4" />
      </Link>
      <p className="mt-4 max-w-sm text-[12.5px] leading-relaxed text-faint">{inPhone() ? KEYS_IN_PHONE : noComputer() ? KEYS_IN_CLOUD : 'Keys stay on this computer. No account needed.'}</p>
    </motion.div>
  )
}
