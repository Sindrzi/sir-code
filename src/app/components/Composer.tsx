import { ArrowUp, ArrowUpRight, AtSign, AudioLines, BookOpenText, Bookmark, Brain, ChartNoAxesColumn, CircleGauge, Copy, Download, Eraser, FilePlus2, FileText, FolderOpen, Hand, Infinity as Endless, Layers, ListChecks, MessageSquareQuote, Mic, Minimize2, Pencil, Play, Plus, RotateCcw, ScanSearch, Scissors, ShieldAlert, SlidersHorizontal, Sparkles, Square, SquareSlash, SquareTerminal, Sun, Target, Undo2, Zap } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'

import { DEFAULT_EFFORT, effortLabel, effortNamed, MAX_MESSAGE_CHARS, MODELS, nextApprovalMode, parseClaudeAgentModelId, type ApprovalMode, type ModelMode } from '../../shared/config'
import { compactMentions, shownOffset } from '../../shared/mentions'
import { commandMatches, modeCommand, parseSlashCommand, SLASH_COMMANDS } from '../../shared/commands'
import { goalCommand } from '../../shared/goal'
import type { ChatKind, InputImage } from '../../shared/types'
import { useModels } from '../lib/api'
import { fillCommand, findCustomCommand, takesArguments, usableCommands, type CustomCommand } from '../../shared/customCommands'
import { boxButtons, composerMode, factFromPrompt } from '../lib/composerKeys'
import { useCommands } from '../lib/commands'
import { cx } from '../lib/cx'
import { onAnnotation } from '../lib/annotations'
import { commandModelNote } from '../lib/modelGroups'
import { desktop } from '../lib/desktop'
import { onOfferedFiles } from '../lib/phone'
import { isTouch, usePhone } from '../lib/phoneLayout'
import { skillsForMenu, useSkills } from '../lib/skills'
import { wordsFor } from '../lib/returnedWords'
import { noComputer } from '../lib/transport'
import { rememberTyped, useComposerKeys } from '../lib/useComposerKeys'
import { useComposerMentions } from '../lib/useComposerMentions'
import { checkAgain, dictate, dropNote, openBox, sendWaits, sentFrom, useDictations } from '../lib/dictations'
import { ApprovalPicker } from './ApprovalPicker'
import { ComposerAttachments } from './ComposerAttachments'
import { ContextMeter } from './ContextMeter'
import { Dictation } from './Dictation'
import { EffortPicker } from './EffortPicker'
import { MentionMenu } from './MentionMenu'
import { MissingModel } from './ChatGptModels'
import { ModelPicker } from './ModelPicker'
import { SpokenText } from './SpokenText'
import { Popover, useToast } from './ui'

/** A row of the "/" list: a command of the app, one kept in a file, or a skill. */
type MenuEntry = { name: string; usage: string; description: string; skill?: boolean; custom?: CustomCommand; /** One of Claude Code's own. */ claude?: boolean }
const groupOf = (entry: MenuEntry) => (entry.claude ? 'Claude' : entry.skill ? 'Skills' : entry.custom ? 'Your commands' : 'Slash commands')

const MODE_TOAST: Record<ApprovalMode, string> = {
  ask: 'Ask mode: risky tools wait for your OK.',
  auto: 'Guarded mode: tools run without asking.',
  all: 'Auto mode: nothing is asked.',
  plan: 'Plan mode: reads and researches, changes nothing.',
}

export function Composer({
  value: full,
  onChange: setFull,
  conversationId,
  workdir,
  kind,
  projectId,
  onSend,
  onQueue,
  onSteer,
  onStop,
  busy,
  judging = false,
  /** The queue is waiting for a manual resume after a stop or a failure. */
  queuePaused,
  disabled,
  placeholder,
  autoFocus,
  model,
  onModelChange,
  effort,
  onEffortChange,
  modelMode,
  costLimit,
  onModelModeChange,
  approvals,
  onApprovalsChange,
  onCommand,
  onBtw,
  onThink,
  chatId,
  onCompact,
  history,
  onEditLast,
  onShell,
  shellRunning,
  onRemember,
  onVoiceMode,
  voiceBar,
  draftOf,
}: {
  value: string
  onChange: (value: string) => void
  /** Where @ looks for files: the saved chat, or what a new one will use. */
  conversationId?: string
  workdir?: string | null
  /** Of a chat that has not begun yet. */
  kind?: ChatKind
  projectId?: string | null
  onSend: (content?: string, images?: InputImage[]) => void
  /** A message typed while a reply is running waits for its turn. */
  onQueue?: (content: string, images?: InputImage[]) => void
  /** Ctrl+Enter: send this now and redirect the running reply. */
  onSteer?: (content: string, images?: InputImage[]) => void
  onStop: () => void
  /** A reply is being generated. */
  busy: boolean
  /** The judge of the chat's goal is thinking: Stop pauses the goal. */
  judging?: boolean
  /** A stop or failure paused the queue; an empty composer shows Play. */
  queuePaused?: boolean
  disabled?: boolean
  placeholder?: string
  autoFocus?: boolean
  /** The model for the next message, and how hard it should think. */
  model: string
  onModelChange: (id: string) => void
  effort: string
  onEffortChange: (id: string) => void
  /** Fast or persistent, and the most a persistent reply may cost. */
  modelMode: ModelMode | ''
  costLimit: number
  onModelModeChange: (mode: ModelMode | '', costLimit?: number) => void
  /** Whether dangerous tools wait for the person's OK. */
  approvals: ApprovalMode
  /** False when the change was not allowed. */
  onApprovalsChange: (mode: ApprovalMode) => Promise<boolean>
  /** A slash command the composer itself does not carry out. */
  onCommand: (name: string, arg: string) => void
  /** /btw: a question answered once, outside the context. */
  onBtw: (text: string) => void
  /** /think: a question answered after a hidden draft is verified. */
  onThink: (text: string) => void
  /** The chat the context meter measures; undefined before its first message. */
  chatId?: string
  onCompact: () => Promise<void>
  /** Earlier prompts in this chat, oldest first, for ↑. */
  history: string[]
  onEditLast?: () => void
  /** "!": run a command on this computer and hand its output to the agent. */
  onShell: (command: string) => void
  shellRunning?: string | null
  /** "#": save a fact to Memory. */
  onRemember: (topic: string, value: string) => void
  /** Starts a spoken conversation; offered where Send is while nothing is typed. */
  onVoiceMode?: () => void
  /** The running voice conversation, shown in place of the controls. */
  voiceBar?: ReactNode
  /** The chat whose draft this is; what is dictated here stays with it. */
  draftOf: string
}) {
  const toast = useToast()
  const slashIcons = {
    context: CircleGauge,
    usage: ChartNoAxesColumn,
    compact: Minimize2,
    autocompact: Minimize2,
    cut: Scissors,
    clear: Eraser,
    retry: RotateCcw,
    undo: Undo2,
    copy: Copy,
    export: Download,
    new: Plus,
    stop: Square,
    continue: Play,
    rename: Pencil,
    remember: Bookmark,
    goal: Target,
    memory: BookOpenText,
    init: FilePlus2,
    theme: Sun,
    btw: MessageSquareQuote,
    think: ScanSearch,
    mode: SlidersHorizontal,
    plan: ListChecks,
    auto: ShieldAlert,
    guarded: ShieldAlert,
    ask: Hand,
    model: Sparkles,
    effort: Brain,
    fast: Zap,
    persistent: Endless,
  } as const
  const ref = useRef<HTMLTextAreaElement>(null)
  const commandList = useRef<HTMLUListElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState(false)
  const [commandIndex, setCommandIndex] = useState(0)
  const [menuClosed, setMenuClosed] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  const [askingPersistent, setAskingPersistent] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const wide = useWide()
  const phone = usePhone()
  const [error, setError] = useState<string | null>(null)
  const [attaching, setAttaching] = useState(false)
  const place = useMemo(() => ({ conversationId, workdir, projectId, kind, chat: draftOf }), [conversationId, workdir, projectId, kind, draftOf])
  // `value` is the text as shown, with @[names]; `full` is what gets sent.
  const mentions = useComposerMentions({ chat: draftOf, full, setFull, input: ref, place, disabled, onError: setError })
  const { value, onChange, files, addAttachments } = mentions
  const mode = composerMode(value)
  const dictations = useDictations(draftOf)
  const spoken = dictations.active
  const dictating = Boolean(spoken)
  // For one moment after another chat was opened, `full` is still the last one's.
  const live = spoken && spoken.draft === full && (spoken.live.settled || spoken.live.provisional) ? { ...spoken.live, place: { start: shownOffset(full, spoken.place.start), end: shownOffset(full, spoken.place.end) } } : null
  /** The message that goes out by itself as soon as it can, as its text was then. */
  const [sending, setSending] = useState<{ chat: string; value: string } | null>(null)
  const keys = useComposerKeys({
    field: ref,
    // The full text, so a recalled prompt keeps what its mentions stand for.
    value: full,
    onChange: setFull,
    history,
    busy: busy || judging,
    onStop,
    onEditLast,
    popupOpen: modelOpen || effortOpen || contextOpen || menu,
  })
  const valueRef = useRef(value)
  valueRef.current = value
  const { data: modelData } = useModels()
  const modelInfo = modelData?.items.find((item) => item.id === model)
  // A picture with a model that only reads text would fail at the server; say
  // so here, while the message is still being written.
  const blind = mentions.unsavedPicture && modelInfo?.images === false

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [value])
  useEffect(() => {
    if (autoFocus && !disabled) ref.current?.focus()
  }, [autoFocus, disabled])
  // A screenshot chosen in the sidebar's preview or Browser lands here as an
  // attachment, with the element or region it shows.
  useEffect(
    () =>
      onAnnotation((attachment) => {
        setError(null)
        addAttachments([attachment])
      }),
    [addAttachments],
  )
  // Photos shared to the phone app from another one.
  const { addFiles } = mentions
  useEffect(() => (disabled ? undefined : onOfferedFiles((files) => void addFiles(files))), [addFiles, disabled])
  // Ctrl+L (and returning from another page) lands here.
  useEffect(() => {
    const focus = () => ref.current?.focus()
    window.addEventListener('sircode:focus-composer', focus)
    return () => window.removeEventListener('sircode:focus-composer', focus)
  }, [])
  // A selection quoted from a message arrives as a Markdown blockquote.
  useEffect(() => {
    const onQuote = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text?.trim()
      if (!text) return
      const current = valueRef.current
      const el = ref.current
      const start = el?.selectionStart ?? current.length
      const end = el?.selectionEnd ?? current.length
      const before = current.slice(0, start)
      const after = current.slice(end)
      const quoted = text
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n')
      const prefix = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
      const suffix = !after ? '\n\n' : after.startsWith('\n') ? '\n' : '\n\n'
      const inserted = `${prefix}${quoted}${suffix}`
      onChange(before + inserted + after)
      requestAnimationFrame(() => {
        el?.focus()
        const caret = before.length + inserted.length
        el?.setSelectionRange(caret, caret)
      })
    }
    window.addEventListener('sircode:quote', onQuote)
    return () => window.removeEventListener('sircode:quote', onQuote)
  }, [onChange])
  const { type } = mentions
  useEffect(() => {
    if (!ref.current) return
    return openBox(draftOf, ref.current, type, () => setSending({ chat: draftOf, value: compactMentions(wordsFor(draftOf)) }))
  }, [draftOf, type])
  const startDictation = () => {
    setError(null)
    dictate(draftOf)
    // The person can go on typing; on a phone that would open the keyboard unasked.
    if (!isTouch()) ref.current?.focus()
  }
  // Every edit starts the command list from the top again.
  useEffect(() => {
    setCommandIndex(0)
    setMenuClosed(false)
  }, [value])
  /** The message as it is sent: the text with its mentions, then what only travels inside it. */
  const composed = (typed = full) => [typed.trim(), ...mentions.extras].filter(Boolean).join('\n\n')
  const length = composed().length
  const canSend =
    !disabled &&
    value.trim().length > 0 &&
    !mentions.saving &&
    length <= MAX_MESSAGE_CHARS &&
    (!busy || Boolean(onQueue || onSteer))
  const buttons = boxButtons({ busy, judging, canSend, isEmpty: !value.trim() && files.length === 0, queuePaused: Boolean(queuePaused), hasVoice: Boolean(onVoiceMode) })
  const over = length > MAX_MESSAGE_CHARS
  const nearLimit = length > MAX_MESSAGE_CHARS * 0.8

  const add = async (kind: 'files' | 'folder') => {
    setMenu(false)
    setError(null)
    const bridge = desktop()
    if (!bridge) {
      picker.current?.click()
      return
    }
    setAttaching(true)
    try {
      addAttachments(await bridge.attach(kind, place.conversationId ?? draftOf))
    } catch {
      setError('That selection could not be read.')
    } finally {
      setAttaching(false)
    }
  }

  /** What the desktop has a button for beside the message, the phone keeps in the + menu. */
  const openFromMenu = (open: (value: boolean) => void) => {
    setMenu(false)
    open(true)
  }
  const startCommand = () => {
    setMenu(false)
    onChange('/')
    ref.current?.focus()
  }

  // A screenshot, picture or file copied elsewhere can be pasted straight in.
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (mentions.takeFiles(event.clipboardData)) event.preventDefault()
  }

  // Typing "/" lists every command; "/c" narrows it to the ones starting with c.
  const typingCommand = value.startsWith('/') && !/\s/.test(value)
  // The chat's skills follow the commands: "/writing-plans the shop".
  const target = chatId ? { conversationId: chatId } : { projectId, folder: workdir }
  const { data: skillList } = useSkills(target, typingCommand)
  const commandFiles = useCommands(target, value.startsWith('/'))
  const custom = commandFiles.data?.commands ?? []
  const claudes = parseClaudeAgentModelId(model) ? (modelData?.claude?.commands ?? []) : []
  const commandMenu: MenuEntry[] =
    typingCommand && !menuClosed
      ? [
          ...SLASH_COMMANDS.filter((command) => commandMatches(command, value.slice(1).toLowerCase(), true) && !(noComputer() && ['memory', 'init'].includes(command.name))),
          ...usableCommands(custom)
            .filter((command) => command.name.startsWith(value.slice(1).toLowerCase()) || (value.length > 2 && command.name.includes(`:${value.slice(1).toLowerCase()}`)))
            .map((command) => ({ name: command.name, usage: `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ''}`, description: command.description, custom: command })),
          ...skillsForMenu(skillList?.skills ?? [], value.slice(1)).filter((skill) => !findCustomCommand(`/${skill.call}`, custom)).map((skill) => ({ name: skill.call, usage: `/${skill.call}`, description: skill.description, skill: true })),
          ...claudes
            .filter(({ name }) => name.toLowerCase().startsWith(value.slice(1).toLowerCase()) && !findCustomCommand(`/${name}`, custom) && !SLASH_COMMANDS.some((command) => command.name === name))
            .map(({ name, description, hint }) => ({ name, usage: `/${name}${hint ? ` ${hint}` : ''}`, description, claude: true })),
        ]
      : []
  // With more commands than fit, keep the arrow-key selection visible.
  useEffect(() => {
    if (!commandMenu.length) return
    commandList.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [commandIndex, commandMenu.length])

  /** Carries out a command here when it is about the model, or hands it on. */
  const run = (raw: string): boolean => {
    const parsed = parseSlashCommand(raw)
    if (!parsed) return false
    const { command, arg } = parsed
    if (command.name === 'context') {
      setContextOpen(true)
      setMenuClosed(true)
      onChange('')
      return true
    }
    const mode = modeCommand(command.name, arg)
    if (mode) {
      if ('error' in mode) {
        setError(mode.error)
        return true
      }
      void onApprovalsChange(mode.mode).then((changed) => changed && toast(MODE_TOAST[mode.mode]))
      setMenuClosed(true)
      onChange('')
      setError(null)
      return true
    }
    if (command.name === 'model') {
      if (!arg) {
        setModelOpen(true)
        setMenuClosed(true)
        onChange('')
        return true
      }
      const known = modelData?.items ?? MODELS
      const found = known.find((item) => item.id === arg)
      if (!found) {
        setError(`No model called \"${arg}\".`)
        return true
      }
      if ('available' in found && found.available === false) {
        setError(found.notReady ?? `${found.name} is not available right now.`)
        return true
      }
      onModelChange(found.id)
      onChange('')
      setError(null)
      return true
    }
    if (command.name === 'effort') {
      const levels = modelInfo?.efforts ?? []
      if (!arg) {
        if (!levels.length) {
          setError(`${modelInfo?.name ?? model} has no thinking effort control.`)
          return true
        }
        setEffortOpen(true)
        onChange('')
        return true
      }
      const level = effortNamed(arg)
      if (level !== DEFAULT_EFFORT && !levels.includes(level)) {
        const always = level === 'none' && modelInfo?.alwaysThinks ? `${modelInfo.name} always thinks. ` : ''
        setError(`${always}Use one of: ${[...levels.map((entry) => (entry === 'none' ? 'off' : entry)), DEFAULT_EFFORT].join(', ')}.`)
        return true
      }
      onEffortChange(level)
      onChange('')
      setError(null)
      return true
    }
    if (command.name === 'fast' || command.name === 'persistent') {
      const word = arg.toLowerCase()
      const name = modelInfo?.name ?? model
      if (word && word !== 'on' && word !== 'off') setError(`Usage: /${command.name} [on|off]`)
      else if (word === 'off') {
        if (modelMode === command.name) onModelModeChange('')
        onChange('')
        setError(null)
      } else if (command.name === 'fast' ? !modelInfo?.fast : !modelInfo?.persistent) {
        setError(command.name === 'persistent' && modelInfo?.persistentByKey ? 'Persistent mode needs an OpenAI API key. Signing in with ChatGPT does not have it.' : `${name} has no ${command.name === 'fast' ? 'Fast' : 'persistent'} mode.`)
      } else {
        if (command.name === 'fast') onModelModeChange(!word && modelMode === 'fast' ? '' : 'fast')
        // The same question as with the button.
        else {
          setEffortOpen(true)
          setAskingPersistent(true)
        }
        onChange('')
        setError(null)
      }
      return true
    }
    if (command.name === 'goal') {
      const wanted = goalCommand(arg)
      if ('error' in wanted) {
        setError(wanted.error)
        return true
      }
    }
    if (command.name === 'cut' && !/^\d+$/.test(arg)) {
      setError('Usage: /cut <n> — keep the last n messages.')
      return true
    }
    if (command.name === 'btw' || command.name === 'think') {
      if (!arg) {
        setError(`Usage: /${command.name} <question> — ${command.name === 'btw' ? 'answered once, kept out of the context' : 'drafted, checked, then answered'}.`)
        return true
      }
      if (command.name === 'btw') onBtw(arg)
      else onThink(arg)
      setMenuClosed(true)
      onChange('')
      setError(null)
      return true
    }
    onCommand(command.name, arg)
    setMenuClosed(true)
    onChange('')
    setError(null)
    return true
  }

  /** Puts a command's text in the box. The person reads it and sends it. */
  const fill = (command: CustomCommand, args: string) => {
    const { text, missing } = fillCommand(command, args)
    const chosen = command.model && modelData?.items.find((item) => item.id === command.model || item.name.toLowerCase() === command.model.toLowerCase())
    if (chosen && chosen.available !== false) onModelChange(chosen.id)
    rememberTyped(full)
    setFull(text)
    setError(null)
    toast([`/${command.name} filled in.`, missing.length ? `Nothing was typed for ${missing.join(', ')}.` : '', command.model ? commandModelNote(command.model, chosen || undefined, model) : '', 'Press Enter to send.'].filter(Boolean).join(' '))
    requestAnimationFrame(() => ref.current?.focus())
  }

  const pick = (command: MenuEntry) => {
    if (command.custom && !takesArguments(command.custom)) return fill(command.custom, '')
    if (command.skill || command.custom || command.claude) {
      onChange(`/${command.name} `)
      setMenuClosed(true)
      return
    }
    // These two are nothing without their argument, so leave the cursor for it.
    if (command.name === 'cut' || command.name === 'btw' || command.name === 'think' || command.name === 'goal' || command.name === 'rename' || command.name === 'remember' || command.name === 'mode') {
      onChange(`/${command.name} `)
      setMenuClosed(true)
      return
    }
    run(`/${command.name}`)
  }

  const submit = (how: 'send' | 'steer' = 'send') => {
    setSending(null)
    setModelOpen(false)
    setEffortOpen(false)
    if (mode === 'shell') {
      const command = value.slice(1).trim()
      if (!command) return setError('Type a command after "!", for example !git status.')
      if (shellRunning) return setError('Wait for the running command to finish.')
      rememberTyped(full)
      onChange('')
      setError(null)
      onShell(command)
      return
    }
    if (mode === 'memory') {
      const fact = factFromPrompt(value)
      if (!fact) return setError('Type what to remember after "#", for example # coffee: black.')
      rememberTyped(full)
      onChange('')
      setError(null)
      onRemember(fact.topic, fact.value)
      return
    }
    const named = parseSlashCommand(full) ? null : findCustomCommand(full, custom)
    if (named) return fill(named.command, named.args)
    if (/^\/[a-z0-9][a-z0-9:-]*(\s|$)/i.test(full) && !parseSlashCommand(full) && commandFiles.isLoading) return setError('Still looking for your commands. Press Enter again.')
    rememberTyped(full)
    // "/plan fix the login page" switches the mode, then sends the rest.
    const command = parseSlashCommand(full)
    const switched = command && modeCommand(command.command.name, command.arg)
    const text = switched && 'text' in switched ? switched.text : ''
    if (command && !text) {
      run(full.trim())
      return mentions.sent()
    }
    const content = composed(command ? text : full)
    const images: InputImage[] = mentions.imagesFor(modelInfo?.images !== false)
    const deliver = () => {
      sentFrom(draftOf)
      mentions.sent()
      setError(null)
      setMenu(false)
      onChange('')
      if (busy) {
        if (how === 'steer' && onSteer) onSteer(content, images.length ? images : undefined)
        else if (onQueue) onQueue(content, images.length ? images : undefined)
        else onSend(content, images.length ? images : undefined)
        return
      }
      onSend(content, images.length ? images : undefined)
    }
    if (!switched || !('mode' in switched)) return deliver()
    setMenuClosed(true)
    // The message goes out in the new mode, so it waits for the change; a mode
    // that was not confirmed leaves the words where they are.
    void onApprovalsChange(switched.mode).then((changed) => {
      if (!changed) return
      toast(MODE_TOAST[switched.mode])
      deliver()
    })
  }

  // Dictated with "stop and send": the text is in the draft by now.
  useEffect(() => {
    const waits = sending?.chat === draftOf && sending.value === value && mentions.saving
    sendWaits(draftOf, waits)
    if (!sending || waits) return
    setSending(null)
    // Leaving the chat left a note there.
    if (sending.chat !== draftOf) return
    if (sending.value !== value) setError((now) => now ?? 'Not sent, because the message changed while a file was being saved.')
    else if (over) setError(`Not sent: the message is ${(length - MAX_MESSAGE_CHARS).toLocaleString()} characters too long.`)
    else if (mode !== 'message') setError(`Not sent, because of the "${value[0]}" at the start. Press Enter if you mean it.`)
    else if (!canSend) setError('Not sent, because messages cannot be sent right now. Your text is kept.')
    else submit()
  }, [sending, value, mentions.saving, draftOf])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && e.shiftKey && !commandMenu.length && !menu && !modelOpen && !effortOpen) {
      e.preventDefault()
      void onApprovalsChange(nextApprovalMode(approvals))
      return
    }
    if (commandMenu.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setCommandIndex((index) => (index + 1) % commandMenu.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setCommandIndex((index) => (index - 1 + commandMenu.length) % commandMenu.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMenuClosed(true)
        return
      }
      if (!e.nativeEvent.isComposing && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
        e.preventDefault()
        const command = commandMenu[commandIndex]
        if (command) pick(command)
        return
      }
    }
    if (mentions.onKeyDown(e)) return
    if (keys.onKey(e)) return
    // An on-screen keyboard has no Shift+Enter: there Enter starts a line and the button sends.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !(phone && isTouch())) {
      e.preventDefault()
      if (canSend) submit(e.ctrlKey || e.metaKey ? 'steer' : 'send')
    }
  }

  const boxText = cx('scrollbar-thin min-w-0 px-4 pb-1 pt-3.5 leading-[1.5] text-fg', mode === 'shell' ? 'font-mono text-[14px]' : 'text-[15px]')
  const sendButton = (
    <button
      type="button"
      onClick={() => submit()}
      disabled={!canSend}
      aria-label={mode === 'shell' ? 'Run the command' : mode === 'memory' ? 'Save to Memory' : busy ? 'Queue message' : 'Send'}
      title={mode === 'shell' ? 'Run the command' : mode === 'memory' ? 'Save to Memory' : busy ? 'Queue for after this reply (Enter)' : 'Send'}
      className="ml-1 grid size-8 shrink-0 place-items-center rounded-full bg-accent text-bg transition-[opacity,transform,background-color] hover:bg-accent/90 active:scale-95 disabled:bg-surface-2 disabled:text-faint disabled:hover:bg-surface-2"
    >
      <ArrowUp className="size-4" />
    </button>
  )

  return (
    <div onPaste={onPaste} className={cx('relative rounded-[22px] border border-line bg-surface shadow-composer transition-[box-shadow,border-color] focus-within:border-line-strong focus-within:shadow-[0_1px_2px_rgb(27_26_23/0.05),0_8px_32px_-12px_rgb(27_26_23/0.22),0_0_0_1px_rgb(27_26_23/0.14)] focus-within:ring-2 focus-within:ring-focus/35', disabled && 'opacity-70')}>
      <input
        ref={picker}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void mentions.addFiles(Array.from(e.target.files))
          e.target.value = ''
        }}
      />
      {commandMenu.length > 0 && (
        <div className="absolute bottom-full left-0 right-0 z-40 mb-2 overflow-hidden rounded-[14px] bg-surface p-1 shadow-pop">
          <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-[0.05em] text-faint">{groupOf(commandMenu[0])}</div>
          <ul ref={commandList} role="listbox" aria-label="Slash commands" className="scrollbar-thin max-h-[min(60vh,26rem)] overflow-y-auto overscroll-contain">
            {commandMenu.map((command, index) => {
              const heading = index > 0 && groupOf(command) !== groupOf(commandMenu[index - 1])
              const Icon = command.claude ? SquareTerminal : command.skill ? Layers : command.custom ? FileText : slashIcons[command.name as keyof typeof slashIcons]
              return (
                <li key={command.usage} role="presentation">
                  {heading && <div className="px-2.5 pb-1 pt-2.5 text-[11px] font-medium uppercase tracking-[0.05em] text-faint">{groupOf(command)}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === commandIndex}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setCommandIndex(index)}
                    onClick={() => pick(command)}
                    className={cx(
                      'flex w-full items-center gap-2.5 rounded-tile px-2.5 py-2 text-left transition-colors',
                      index === commandIndex ? 'bg-surface-2' : 'hover:bg-surface-2',
                    )}
                  >
                    <Icon className="size-4 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-[12.5px] font-medium text-fg">{command.usage}</span>
                      <span className="block truncate text-[11.5px] text-faint">{command.description}</span>
                    </span>
                    {command.custom && <span className="shrink-0 text-[11px] text-faint">{command.custom.scope === 'project' ? 'Project' : 'Yours'}</span>}
                    {index === commandIndex && <span className="shrink-0 pr-0.5 font-mono text-[11px] text-faint">↵</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {mentions.menu && <MentionMenu results={mentions.menu.results} index={mentions.menu.index} onIndex={mentions.setIndex} onPick={mentions.pick} />}
      {mentions.dropping && (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center rounded-[22px] border-2 border-dashed border-accent bg-surface/90 text-[13px] font-medium text-accent">
          Drop to attach
        </div>
      )}
      <ComposerAttachments files={files} previews={mentions.previews} others={mentions.others} place={place} onRemove={mentions.remove} />
      {blind && (
        <p className="px-4 pt-2 text-[12px] text-danger">{modelInfo?.name} cannot see images. Switch to a model that can.</p>
      )}
      <MissingModel model={model} onChoose={disabled ? undefined : () => setModelOpen(true)} className="border-b border-line px-4 py-2.5" />
      <div className="grid">
        <textarea
          ref={ref}
          rows={1}
          value={value}
          disabled={disabled}
          placeholder={`${placeholder ?? 'Message'}${wide && !disabled ? `   / commands · ${kind === 'chat' ? '' : '! shell · '}# memory · ↑ history` : ''}`}
          aria-label="Message"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onSelect={mentions.onSelect}
          onBlur={mentions.onBlur}
          className={cx(
            boxText,
            'block w-full resize-none bg-transparent placeholder:text-faint focus:outline-none [grid-area:1/1]',
            // While words are spoken into it, SpokenText shows the draft with them.
            live && 'overflow-hidden text-transparent! caret-transparent placeholder:text-transparent! selection:bg-transparent',
          )}
        />
        {live && <SpokenText field={ref} value={value} text={live} className={cx(boxText, 'max-md:text-[16px] [grid-area:1/1]')} />}
      </div>
      {(shellRunning || mode !== 'message' || keys.escapeHint) && (
        <p className="flex min-w-0 items-center gap-1.5 px-4 pt-1 text-[11.5px] text-muted" aria-live="polite">
          {keys.escapeHint ? (
            <span className="truncate">{keys.escapeHint}</span>
          ) : mode === 'shell' ? (
            <>
              <SquareTerminal className="size-3.5 shrink-0 text-accent" />
              <span className="truncate">Runs on this computer now; the agent gets the output</span>
            </>
          ) : mode === 'memory' ? (
            <>
              <Bookmark className="size-3.5 shrink-0 text-accent" />
              <span className="truncate">Saves a fact to Memory for every chat</span>
            </>
          ) : (
            <>
              <SquareTerminal className="size-3.5 shrink-0 animate-pulse text-accent" />
              <span className="truncate">
                Running <code className="font-mono">{shellRunning}</code>
              </span>
            </>
          )}
        </p>
      )}
      {busy && mode === 'message' && !dictating && ((!voiceBar && !phone) || canSend) && (
        <div className="flex items-center gap-2 px-4 py-1 text-[11px] text-faint">
          <span className="min-w-0 flex-1 truncate">{phone ? 'Send waits for this reply' : 'Enter queues · Ctrl+Enter steers · Esc stops'}</span>
          <button
            type="button"
            onClick={() => submit('steer')}
            disabled={!canSend}
            title="Send this into the running reply now (Ctrl+Enter)"
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[7px] border border-line bg-bg px-2 text-[11px] font-medium text-muted transition-colors hover:border-line-strong hover:text-fg disabled:opacity-35 max-md:px-3 max-md:text-[13px]"
          >
            <ArrowUpRight className="size-3" /> Steer
          </button>
        </div>
      )}
      {!busy && queuePaused && <p className="px-4 pt-1 text-[11px] text-faint">Queue paused · press play to continue</p>}
      {error && <p className="px-4 pt-1 text-[12px] text-danger">{error}</p>}
      {sending && mentions.saving && (
        <p role="status" className="px-4 pt-1 text-[12px] text-muted">
          Sends when the file is saved.
        </p>
      )}
      {dictations.note && (
        <p role="status" className="px-4 pt-1 text-[12px] leading-snug text-muted">
          {dictations.note}{' '}
          <button type="button" onClick={() => dropNote(draftOf)} className="tap font-medium text-fg underline underline-offset-2">
            OK
          </button>
        </p>
      )}
      {dictations.unchecked.map((one) => (
        <p key={one.id} role="status" className="px-4 pt-1 text-[12px] leading-snug text-muted">
          {one.send && 'Not sent. '}The dictated text was not checked, and its last words may be missing: {one.error}{' '}
          <button type="button" onClick={() => void checkAgain(one.id)} disabled={one.trying} className="tap font-medium text-fg underline underline-offset-2 disabled:opacity-60">
            {one.trying ? 'Checking…' : 'Check again'}
          </button>
        </p>
      ))}
      {spoken ? (
        <Dictation
          key={spoken.id}
          dictation={spoken}
          sendLabel={busy ? 'queue the message' : 'send'}
          canSend={!disabled && mode === 'message' && (!busy || Boolean(onQueue || onSteer))}
          keysTaken={Boolean(mentions.menu) || commandMenu.length > 0}
        />
      ) : voiceBar ? (
        <div className="flex min-w-0 items-end">
          <div className="min-w-0 flex-1">{voiceBar}</div>
          {canSend && <div className="shrink-0 pb-2 pr-2">{sendButton}</div>}
        </div>
      ) : (
      <div className="flex min-w-0 items-center justify-between gap-1 px-2 pb-2 max-md:px-1 max-md:pb-1">
        <div className="relative flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => (phone ? setMenu(true) : void add('files'))}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenu((open) => !open)
            }}
            disabled={disabled || attaching}
            aria-label={phone ? 'Add to the message' : 'Add a file'}
            title={phone ? undefined : 'Add a file from this computer (right-click for more)'}
            className={cx(
              'grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40',
              attaching && 'animate-pulse',
            )}
          >
            <Plus className="size-4" />
          </button>
          <ApprovalPicker value={approvals} onChange={(mode) => void onApprovalsChange(mode)} disabled={disabled} />
          <Popover open={menu} onClose={() => setMenu(false)} role="group" aria-label="Add to the message" className="absolute bottom-full left-0 z-20 mb-2 w-56 overflow-hidden rounded-card border border-line bg-surface py-1 shadow-card">
            <button type="button" onClick={() => void add('files')} className={menuRow}>
              <FileText className="size-4 text-faint" />
              Files…
            </button>
            {desktop() && (
              <button type="button" onClick={() => void add('folder')} className={menuRow}>
                <FolderOpen className="size-4 text-faint" />
                Folder…
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMenu(false)
                mentions.openMenu()
              }}
              className={menuRow}
            >
              <AtSign className="size-4 text-faint" />
              Mention a file or chat…
            </button>
            {phone && (
              <>
                <button type="button" onClick={startCommand} className={menuRow}>
                  <SquareSlash className="size-4 text-faint" />
                  Commands and skills…
                </button>
                <hr className="my-1" />
                {Boolean(modelInfo?.efforts.length || modelInfo?.fast || modelInfo?.persistent) && (
                  <button type="button" onClick={() => openFromMenu(setEffortOpen)} className={menuRow}>
                    <Brain className="size-4 text-faint" />
                    {modelInfo?.efforts.length ? 'Thinking effort' : 'Speed'}
                    <span className="ml-auto text-faint">{modelMode === 'persistent' ? 'Persistent' : modelMode === 'fast' ? 'Fast' : effort === DEFAULT_EFFORT ? 'Default' : effortLabel(effort)}</span>
                  </button>
                )}
                <button type="button" onClick={() => openFromMenu(setContextOpen)} className={menuRow}>
                  <CircleGauge className="size-4 text-faint" />
                  Context
                </button>
              </>
            )}
          </Popover>
          {nearLimit && (
            <span
              className={cx('text-[12px] tabular-nums', over ? 'font-medium text-danger' : 'text-faint')}
              aria-live="polite"
              title={over ? 'Too long to send' : 'Message length'}
            >
              {length.toLocaleString()} / {MAX_MESSAGE_CHARS.toLocaleString()}
            </span>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-0.5">
          {/* Claude Agent keeps its own context, which this meter knows nothing of. */}
          {!parseClaudeAgentModelId(model) && <ContextMeter
            conversationId={chatId}
            projectId={projectId}
            folder={workdir}
            kind={kind}
            model={model}
            busy={busy}
            open={contextOpen}
            onOpenChange={setContextOpen}
            onCompact={onCompact}
          />}
          <EffortPicker
            model={model}
            value={effort}
            onChange={onEffortChange}
            mode={modelMode}
            costLimit={costLimit}
            onModeChange={onModelModeChange}
            asking={askingPersistent}
            onAsk={setAskingPersistent}
            disabled={disabled}
            open={effortOpen}
            onOpenChange={setEffortOpen}
          />
          <ModelPicker
            value={model}
            onChange={onModelChange}
            disabled={disabled}
            up
            align="end"
            open={modelOpen}
            onOpenChange={setModelOpen}
          />
          <button
            type="button"
            onClick={startDictation}
            disabled={disabled}
            aria-label="Dictate"
            title="Dictate: speech becomes text in the message"
            className={cx('grid size-8 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-40', canSend && buttons.stop && 'max-md:hidden')}
          >
            <Mic className="size-4" />
          </button>
          {buttons.stop && (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              title={busy ? 'Stop the reply (Esc)' : 'Pause the goal (Esc)'}
              className={cx(
                'ml-1 grid size-8 shrink-0 place-items-center rounded-full transition-[transform,background-color] active:scale-95',
                canSend ? 'border border-line text-fg hover:bg-surface-2' : 'bg-fg text-bg',
              )}
            >
              <Square className="size-3.5 fill-current" />
            </button>
          )}
          {buttons.main === null ? null : buttons.main === 'resume' ? (
            <button
              type="button"
              onClick={() => submit()}
              aria-label="Resume the queue"
              title="Resume the queue"
              className="ml-1 grid size-8 place-items-center rounded-full bg-accent text-bg transition-transform hover:bg-accent/90 active:scale-95"
            >
              <Play className="size-4 fill-current" />
            </button>
          ) : buttons.main === 'voice' ? (
            <button
              type="button"
              onClick={onVoiceMode}
              disabled={disabled}
              aria-label="Voice mode"
              title="Talk: a spoken conversation"
              className="ml-1 grid size-8 shrink-0 place-items-center rounded-full bg-accent text-bg transition-[opacity,transform,background-color] hover:bg-accent/90 active:scale-95 disabled:bg-surface-2 disabled:text-faint"
            >
              <AudioLines className="size-4" />
            </button>
          ) : (
            sendButton
          )}
        </div>
      </div>
      )}
    </div>
  )
}

const menuRow =
  'flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50'

/** Whether there is room for the shortcuts in the placeholder. */
function useWide(): boolean {
  const query = '(min-width: 640px)'
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(query)
      media.addEventListener('change', changed)
      return () => media.removeEventListener('change', changed)
    },
    () => window.matchMedia(query).matches,
    () => true,
  )
}
