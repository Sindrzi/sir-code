// Files added in the composer, and the bridge to the desktop shell.
//
// In the desktop app the system picker returns small text inline and anything
// bigger as a copy inside the agent's workspace. In a browser there is no
// bridge: a plain file input can only hand over the text of small files.

import type { FileFacts } from '../../shared/fileFacts'
import type { FileKind } from '../../shared/fileKinds'

/** A card from a page of the built-in browser. */
export type PageNotice =
  | { kind: 'ask'; key: number; page: number; text: string }
  | { kind: 'note'; key: number; page: number; n: number; host: string; title: string; body: string }
  | { kind: 'gone'; page: number }

export type Attachment = {
  /** Inline text travels with the message, images as pictures; workspace files are read by the tools. */
  kind: 'inline' | 'workspace' | 'image'
  name: string
  size: number
  /** When the person's file was last changed, in ms. */
  modified?: number
  /** Its dimensions, length and dates, once the desktop service has read them. */
  facts?: FileFacts
  /** The text, when it travelled inline. */
  content?: string
  /** Where it lives: the workspace path for copied files, the disk path for inline ones. */
  path?: string
  /** A short description of what was copied. */
  summary?: string
  /** The picture itself, as a data URL, when the model can be shown it. */
  dataUrl?: string
  /** The image's mime type, e.g. image/png. */
  mediaType?: string
  /** Extra context sent with a screenshot: the element or region it shows. */
  context?: string
  /** The short comment typed on a screenshot. */
  note?: string
}

/** A file as the side panel shows it. `locked` says why it cannot be edited. */
/** `url` is null for a page outside the app's folders: it is shown after a click. */
export type EmbeddedFile = { path: string; size: number; kind: FileKind; url: string | null; plan: ServerPlan | null }

export type FileView =
  | { binary: true; hex: string; size: number; truncated: boolean }
  | { binary?: undefined; text: string; size: number; truncated: boolean; locked?: string; version?: string; bom: boolean; crlf: boolean }

export type FileEntry = { name: string; path: string; dir: boolean; size: number }

/** How to start a web server for a linked project. */
export type ServerPlan = { command: string; cwd: string; label: string; kind: 'node' | 'python' }
export type ServerStart = { ok: boolean; url?: string | null; command?: string; message?: string; error?: string }

/** One artifact in the sidebar: a page, a deck, a document or any file. */
export type ArtifactInfo = {
  id: string
  title: string
  description: string
  kind: 'page' | 'slides' | 'document' | 'pdf' | 'image' | 'text' | 'file' | string
  entry: string
  entryName: string
  files: number
  bytes: number
  updatedAt: number
  url: string | null
}

export type ArtifactInput = {
  title: string
  kind?: 'page' | 'slides' | 'document'
  description?: string
  html?: string
  text?: string
  slides?: { title: string; body?: string; html?: string }[]
}

export type WindowState = { maximized: boolean; full: boolean; focused: boolean }

export type AppMenu = { label: string; items: ({ separator: true } | { id: string; label: string; keys: string; enabled: boolean })[] }

/** As electron/updates.mjs keeps it. `installed` is false for a copy that runs from its source folder. */
export type UpdateState = {
  version: string
  /** It can replace itself. */
  installed: boolean
  /** Why it cannot: run from its source folder, or it stands where nothing can be replaced. */
  why: 'source' | 'place' | null
  /** Quitting installs what was downloaded; not where the system asks for a password. */
  onQuit: boolean
  auto: boolean
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error'
  latest: string | null
  notes: string
  percent: number
  checkedAt: number
  error: string
}

/** What the page-side picker leaves behind for the app. */
export type AnnotationPick = {
  cancelled?: boolean
  kind: 'element' | 'region'
  selector?: string
  tag?: string
  shape?: 'region' | 'lasso'
  rect: { x: number; y: number; width: number; height: number }
  viewport?: { width: number; height: number }
  page?: { url: string; title: string }
  parent?: string
  html?: string
  text?: string
  accessibility?: { name: string; role: string; focusable: boolean }
  box?: { margin: string; padding: string }
  nearby?: { selector: string; text: string } | null
  points?: { x: number; y: number }[]
}

export type GitStatus = {
  repo: boolean
  path?: string
  root?: string
  branch?: string
  ahead?: number
  behind?: number
  files?: { status: string; staged?: boolean; path: string }[]
  error?: string
}

export type GitCommit = { hash: string; author: string; when: string; subject: string }

export type SearchProviderId = 'google' | 'brave' | 'exa'

/** What the desktop's ChatGPT sign-in hands back: tokens once, or a reason. */
export type ChatGptConnectResult =
  | {
      ok: true
      email: string
      clientId: string
      hostId: string
      accessToken: string
      refreshToken: string
      idToken: string
      scopes: string
      expiresAt: number
    }
  | { ok: false; error: string }

/** One saved search API, without its secret. */
export type SearchApiEntry = {
  id: string
  provider: SearchProviderId
  label: string
  cx: string
  enabled: boolean
  hasKey: boolean
  keyHint: string
}

/** What Settings sends back. An empty key keeps the saved one. */
export type SearchApiInput = {
  id: string
  provider: SearchProviderId
  label: string
  key?: string
  cx: string
  enabled: boolean
}

export type SearchApiList = { entries: SearchApiEntry[]; max: number }

export type SearchApiTest = {
  ok: boolean
  provider: SearchProviderId
  name: string
  count?: number
  ms: number
  error?: string
}

/** Which automatic notifications the person wants. */
export type NotificationSettings = { done: boolean; error: boolean; needsYou: boolean }

export interface ShotState {
  /** As Electron writes it, such as "Alt+P"; null when it is off. */
  shortcut: string | null
  standard: string
  /** Another program has it, so it does nothing. */
  taken: boolean
  /** The one that the last save refused because another program has it. */
  refused: string | null
  wayland: boolean
}

/** keep: closing the window leaves the app running; login: starts with the computer, null where it cannot. */
export type BackgroundSettings = { keep: boolean; notice: boolean; login: boolean | null }

/** What the voice panel shows; `tone` is who talks. */
export type VoicePanelState = { label: string; title: string; tone: 'you' | 'agent' | 'idle' | 'problem'; muted: boolean; quiet: boolean; canMute: boolean; canTalk: boolean; dark: boolean }

/** `via` is where it appeared; `reason` is why the system did not take it. */
export type NotificationResult = { shown: boolean; via?: 'system' | 'app'; reason?: string }

/** A notice shown inside the app window; the agent's own messages have no kind or chat. */
export type AppNotice = { kind?: 'done' | 'error' | 'approval' | 'question'; conversationId?: string; title: string; body: string }

export type PhoneOptions = { way: 'network' | 'relay'; relay: string; address: string; allowShell: boolean; neverAuto: boolean }

/** The phone connection, as the desktop app reports it. */
export type SyncPlace = { kind: 'account' | 'host' | 'join' | 'folder' | 'webdav' | 's3'; label: string; code?: string; port?: number }
/** Where the chats of this computer are kept the same, and the account. */
export type SyncStatus = {
  /** This copy knows where accounts are kept. */
  service: boolean
  device: string
  /** What was chosen at the first start; null before that. */
  start: null | 'guest' | 'account'
  account: { id: string; email: string; name: string } | null
  place: SyncPlace | null
  paused: boolean
  state: 'off' | 'working' | 'ok' | 'problem'
  message: string
  last: number
  problems: { title: string; message: string }[]
  waiting: number
  /** Grows when a round changed chats here. */
  changes: number
}
export type SignInOptions = { ready: boolean; open: boolean; google: boolean; apple: boolean; email: boolean; problem?: string }
export type AccountPage = { id: string; email: string; name: string; used: number; room: number; devices: { id: string; name: string; way: string; since: number; seen: number; here: boolean }[] }

export type PhoneStatus = {
  enabled: boolean
  /** What an own relay has to be told; not a secret. Null until the connection was on once. */
  computerId: string | null
  options: PhoneOptions
  state: 'off' | 'connecting' | 'online'
  error: string | null
  addresses: { address: string; name: string }[]
  devices: { id: string; name: string; pairedAt: number; lastSeen: number; online: boolean }[]
  /** A code being shown, or the phone that used it and waits for an answer. */
  pairing: { text: string | null; expires: number; phone: { name: string; digits: string } | null } | null
  ended: 'done' | 'refused' | 'expired' | 'left' | null
}

type DesktopBridge = {
  /** The system's name in Node: win32, darwin or linux. */
  platform?: string
  window?: {
    state: () => Promise<WindowState | null>
    onState: (listener: (state: WindowState) => void) => () => void
    do: (action: 'minimize' | 'maximize' | 'close') => Promise<void>
    color: (color: string) => Promise<void>
    menu: () => Promise<AppMenu[]>
    runMenu: (id: string) => Promise<void>
  }
  attach: (kind: 'files' | 'folder', chat?: string) => Promise<Attachment[]>
  copyToWorkspace: (paths: string[], chat?: string) => Promise<Attachment[]>
  workspace: () => Promise<string>
  /** Opens a project's folder to the tools for this run of the app. */
  allowWorkspace: (folder: string) => Promise<boolean>
  /** The system folder picker; null when the user cancelled. */
  pickFolder: () => Promise<string | null>
  /** Sign in with ChatGPT, run by the desktop app's loopback OAuth flow. */
  chatgpt?: {
    connect: () => Promise<ChatGptConnectResult>
  }
  /** Paid web-search providers, kept by the desktop app rather than the page. */
  searchApis?: {
    list: () => Promise<SearchApiList>
    save: (entries: SearchApiInput[]) => Promise<SearchApiList>
    test: (id: string) => Promise<SearchApiTest>
  }
  notifications?: {
    get: () => Promise<NotificationSettings>
    save: (changes: Partial<NotificationSettings>) => Promise<NotificationSettings>
    test: () => Promise<NotificationResult>
  }
  /** Going on in the tray after the window is closed. */
  background?: {
    get: () => Promise<BackgroundSettings>
    save: (changes: Partial<BackgroundSettings>) => Promise<BackgroundSettings>
  }
  /** The small voice panel shown while the window is away; null when no conversation runs. */
  voice?: {
    say: (state: VoicePanelState | null) => void
    onDo: (listener: (deed: 'mute' | 'quiet' | 'talk' | 'end') => void) => () => void
  }
  /** "New chat" in the tray. */
  onNewChat?: (listener: () => void) => () => void
  /** Connecting a phone; every call answers with the new state. */
  phone?: {
    get: () => Promise<PhoneStatus>
    enable: () => Promise<PhoneStatus>
    disable: () => Promise<PhoneStatus>
    setOptions: (changes: Partial<PhoneOptions>) => Promise<PhoneStatus>
    pair: () => Promise<PhoneStatus>
    confirm: (accept: boolean) => Promise<PhoneStatus>
    remove: (id: string) => Promise<PhoneStatus>
    onChange: (listener: (status: PhoneStatus) => void) => () => void
  }
  sync?: {
    act: <Answer = SyncStatus>(action: string, value?: unknown) => Promise<Answer>
    onChange: (listener: (status: SyncStatus) => void) => () => void
  }
  onNotice?: (listener: (notice: AppNotice) => void) => () => void
  onOpenChat?: (listener: (conversationId: string) => void) => () => void
  /** The sidebar's Files app, available in the desktop app only. */
  files?: {
    list: (folder: string) => Promise<{ path: string; /** Null at the top of a disk. */ parent: string | null; entries: FileEntry[] }>
    read: (file: string) => Promise<FileView>
    office: (file: string) => Promise<{ html: string; note?: string }>
    /** `conflict` when the file changed since `version` was read; it is left alone then. */
    save: (file: string, change: { text: string; version?: string; bom?: boolean; crlf?: boolean; force?: boolean }) => Promise<{ version: string; size: number; conflict?: undefined } | { conflict: true }>
    /** How much of a text is a path, and whether it is a folder; null when nothing is there. `base` is the chat's folder. */
    find: (text: string, base: string | null, chat?: string) => Promise<{ length: number; dir: boolean } | null>
    preview: (file: string) => Promise<string>
    /** The file a reply shows with @path; null when there is no one such file. */
    embed: (text: string, base: string | null, chat?: string, /** Only at that very place, not one with the same name elsewhere. */ exact?: boolean) => Promise<EmbeddedFile | null>
    open: (text: string, base: string | null, chat?: string) => Promise<{ ok: boolean; error?: string }>
    /** The right-click menu of a file, drawn by the system. */
    menu: (text: string, base: string | null, chat?: string) => Promise<{ ok: boolean; error?: string }>
    onProblem: (listener: (message: string) => void) => () => void
    server: (file: string, base: string | null, chat?: string) => Promise<ServerPlan | null>
    /** `chat` is where its page opens, also when another chat is on screen by then. */
    startServer: (file: string, chat: string | null, base: string | null) => Promise<ServerStart>
  }
  /** The sidebar's Artifacts panel, available in the desktop app only. */
  artifacts?: {
    list: () => Promise<ArtifactInfo[]>
    create: (input: ArtifactInput) => Promise<{ id: string; entry: string; kind: string; title: string }>
    import: (mode?: 'files' | 'folder') => Promise<{ id: string; entry: string }[]>
    open: (id: string) => Promise<boolean>
    reveal: (id: string) => Promise<boolean>
    remove: (id: string) => Promise<boolean>
    exportPdf: (id: string) => Promise<{ path: string; name: string }>
  }
  /** The sidebar's Diff app, available in the desktop app only. */
  git?: {
    status: (folder: string) => Promise<GitStatus>
    log: (folder: string, limit?: number) => Promise<{ repo: boolean; root?: string; commits?: GitCommit[]; error?: string }>
    diff: (folder: string, options: { file?: string; staged?: boolean; commit?: string }) => Promise<{ diff: string }>
  }
  /** The sidebar's Browser, available in the desktop app only. */
  web?: {
    /** A page is ready in a tab of a chat; without a chat the tab is shared with every chat. */
    register: (id: number, chat: string | null, tab: string) => Promise<boolean>
    unregister: (id: number) => Promise<boolean>
    /** The tab a chat's agent works in; null when it has none. */
    activate: (chat: string, tab: string | null) => Promise<boolean>
    /** The tabs of the panel on screen. The other pages are hidden, and only a few of them stay. */
    show: (tabs: string[]) => Promise<boolean>
    /** The chat was deleted. */
    drop: (chat: string) => Promise<boolean>
    settings: (value: Partial<{
      cursor: boolean
      movement: boolean
      humanizer: boolean
      direction: boolean
      shock: boolean
      glow: boolean
    }>) => Promise<boolean>
    cursorDone: (id: number) => Promise<boolean>
    /** Removes the cursor of a chat's agent when its turn is over. */
    hideCursor: (chat: string) => Promise<boolean>
    clearData: (id: number, mode: 'cache' | 'cookies' | 'all') => Promise<boolean>
  }
  /** Picking an element or drawing a region to comment on. */
  annotate?: {
    capture: (rect: { x: number; y: number; width: number; height: number }) => Promise<string | null>
    startWeb: (id: number, mode: 'element' | 'region' | 'lasso') => Promise<boolean>
    readWeb: (id: number) => Promise<AnnotationPick | null>
    stopWeb: (id: number) => Promise<boolean>
    frame: (url: string, mode: 'element') => Promise<AnnotationPick>
  }
  /**
   * A page is wanted for a chat, at an address or where its page was last. The
   * answer is its tab, or null when the chat has none. Here and below: without
   * a chat the person clicked something, so it is the chat on screen.
   */
  /** What a page says or asks; `page` is its id. */
  onWebNotice?: (listener: (notice: PageNotice) => void) => () => void
  answerWebNotice?: (key: number, allow: boolean) => Promise<void>
  clickWebNotice?: (page: number, n: number) => Promise<void>
  /** A page asks for a link in a new tab; `id` is the page's own. */
  onWebNewTab?: (listener: (event: { id: number; url: string; private?: boolean }) => void) => () => void
  onWebOpen?: (listener: (event: { chat?: string; url?: string }) => { tab: string; fresh: boolean } | null) => () => void
  /** The window was minimised or hidden. */
  onWindowAway?: (listener: () => void) => () => void
  /** Hidden pages that may go. */
  onWebClose?: (listener: (event: { tabs: string[] }) => void) => () => void
  /** The agent is about to act on the page; the cursor should go there. */
  onWebCursor?: (listener: (event: { id: number; x: number; y: number; kind: 'click' | 'move' }) => void) => () => void
  /** A file or folder the agent asked to show in the right sidebar. */
  onPreview?: (listener: (event: { chat?: string; path: string; folder?: boolean; line?: number }) => void) => () => void
  /** The agent asked to close the sidebar preview. */
  onPreviewClose?: (listener: (event: { chat?: string }) => void) => () => void
  /** The agent asked to reload the file in the sidebar preview. */
  onPreviewReload?: (listener: (event: { chat?: string }) => void) => () => void
  /** The shortcut that takes a screenshot of the window in front. */
  shot?: {
    get: () => Promise<ShotState | null>
    /** null turns it off, 'default' takes the one the app came with. */
    save: (shortcut: string | null) => Promise<ShotState | null>
    /** While a new one is recorded, pressing the present one only says so. */
    recording: (on: boolean) => void
    onPressed: (listener: () => void) => () => void
  }
  /** A window screenshot taken with that shortcut. */
  onAppScreenshot?: (listener: (event: { dataUrl: string; target: string; summary?: string; context: string }) => void) => () => void
  /** Removing the app; the kind is null where the system does that, as Windows does, or for a copy run from its source. */
  uninstall?: {
    kind: () => Promise<'mac' | 'appimage' | 'deb' | null>
    /** Removes the data named here and the program, for good. */
    run: (kinds: ('chats' | 'settings' | 'keys' | 'models')[]) => Promise<boolean>
  }
  /** New versions of the app itself. */
  updates?: {
    state: () => Promise<UpdateState | null>
    check: () => Promise<UpdateState | null>
    download: () => Promise<UpdateState | null>
    setAuto: (on: boolean) => Promise<UpdateState | null>
    install: () => Promise<boolean | null>
    onState: (listener: (state: UpdateState) => void) => () => void
  }
  /** The sidebar's terminal panel, available in the desktop app only. */
  terminal?: {
    open: (shell?: string, cwd?: string) => Promise<{ id: string; shell: string; cwd: string }>
    write: (id: string, input: string) => Promise<{ shell: string }>
    snapshot: (id: string) => Promise<{ id: string; shell: string; cwd: string; output: string; exited: boolean }>
    setShell: (id: string, shell: string) => Promise<{ shell: string }>
    close: (id: string) => Promise<{ ok: boolean }>
    /** Calls `listener` for every chunk a terminal prints; returns an unsubscribe. */
    onData: (listener: (event: { id: string; text: string; /** What ran there is over. */ ended?: { code: number | null } | null }) => void) => () => void
    /** Runs one command, which ends the terminal when it ends. */
    run: (cwd: string, command: string, file: string) => Promise<{ id: string }>
    /** The runs of files that are there already. */
    runs: () => Promise<{ id: string; file: string; output: string; ended: { code: number | null } | null }[]>
    stop: (id: string) => Promise<boolean>
  }
}

declare global {
  interface Window {
    sircodeDesktop?: DesktopBridge
  }
}

export const desktop = (): DesktopBridge | undefined => (typeof window === 'undefined' ? undefined : window.sircodeDesktop)

export const formatSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** How an attachment appears in the message the model reads. */
export function attachmentText(attachment: Attachment): string {
  if (attachment.kind === 'inline' && typeof attachment.content === 'string') {
    return `Attached file: ${attachment.name} (${formatSize(attachment.size)})\n\`\`\`\n${attachment.content}\n\`\`\``
  }
  if (attachment.kind === 'image') {
    return `Attached image: ${attachment.name} (${formatSize(attachment.size)})${attachment.context ? `\n${attachment.context}` : ''}`
  }
  return `Added to the workspace: ${attachment.path ?? attachment.name}${attachment.summary ? ` (${attachment.summary})` : ''}\nRead it with the file tools (list_files, read_file, grep).`
}
