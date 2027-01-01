// The bridge the app's page uses to ask the desktop shell for files.
// Only these three calls are exposed; the page never sees Node or the disk.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('sircodeDesktop', {
  /** Opens the system picker and returns what the user chose, already prepared. */
  attach: (kind, chat) => ipcRenderer.invoke('sircode:attach', kind === 'folder' ? 'folder' : 'files', typeof chat === 'string' ? chat : ''),
  platform: process.platform,
  /** The window's own bar is drawn by the page: its buttons, state and menu. */
  window: {
    state: () => ipcRenderer.invoke('sircode:window-state'),
    onState: (listener) => {
      const handler = (_event, state) => listener(state)
      ipcRenderer.on('sircode:window-state', handler)
      return () => ipcRenderer.removeListener('sircode:window-state', handler)
    },
    do: (action) => ipcRenderer.invoke('sircode:window-do', action),
    color: (color) => ipcRenderer.invoke('sircode:window-color', color),
    menu: () => ipcRenderer.invoke('sircode:menu'),
    runMenu: (id) => ipcRenderer.invoke('sircode:menu-run', id),
  },
  /** Copies files into the workspace, for when a message would get too long. */
  copyToWorkspace: (paths, chat) => ipcRenderer.invoke('sircode:copy', paths, chat),
  workspace: () => ipcRenderer.invoke('sircode:workspace'),
  /** Lets the tools work in a project's folder as well as the workspace. */
  allowWorkspace: (folder) => ipcRenderer.invoke('sircode:allow-workspace', folder),
  /** The system folder picker, for a project's folder. */
  pickFolder: () => ipcRenderer.invoke('sircode:pick-folder'),
  /** Sign in with ChatGPT: opens the browser and returns the tokens once. */
  chatgpt: {
    connect: () => ipcRenderer.invoke('sircode:chatgpt-connect'),
  },
  /** Paid web-search APIs: read (keys masked), save and test one. */
  searchApis: {
    list: () => ipcRenderer.invoke('sircode:search-apis'),
    save: (entries) => ipcRenderer.invoke('sircode:search-apis-save', entries),
    test: (id) => ipcRenderer.invoke('sircode:search-apis-test', id),
  },
  /** Which notifications the person wants, and a test one. */
  notifications: {
    get: () => ipcRenderer.invoke('sircode:notifications'),
    save: (changes) => ipcRenderer.invoke('sircode:notifications-save', changes),
    test: () => ipcRenderer.invoke('sircode:notifications-test'),
  },
  /** Going on in the tray after the window is closed. */
  background: {
    get: () => ipcRenderer.invoke('sircode:background'),
    save: (changes) => ipcRenderer.invoke('sircode:background-save', changes),
  },
  /** The voice conversation, for the small panel that shows it while the window is away. */
  voice: {
    say: (state) => ipcRenderer.send('sircode:voice-say', state),
    onDo: (listener) => {
      const handler = (_event, deed) => listener(deed)
      ipcRenderer.on('sircode:voice-do', handler)
      return () => ipcRenderer.removeListener('sircode:voice-do', handler)
    },
  },
  /** "New chat" in the tray. */
  onNewChat: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('sircode:new-chat', handler)
    return () => ipcRenderer.removeListener('sircode:new-chat', handler)
  },
  /** Connecting a phone, and what it may do. */
  phone: {
    get: () => ipcRenderer.invoke('sircode:phone', 'status'),
    enable: () => ipcRenderer.invoke('sircode:phone', 'enable'),
    disable: () => ipcRenderer.invoke('sircode:phone', 'disable'),
    setOptions: (changes) => ipcRenderer.invoke('sircode:phone', 'setOptions', changes),
    pair: () => ipcRenderer.invoke('sircode:phone', 'startPairing'),
    confirm: (accept) => ipcRenderer.invoke('sircode:phone', 'confirm', accept),
    remove: (id) => ipcRenderer.invoke('sircode:phone', 'remove', id),
    onChange: (listener) => {
      const handler = (_event, status) => listener(status)
      ipcRenderer.on('sircode:phone-status', handler)
      return () => ipcRenderer.removeListener('sircode:phone-status', handler)
    },
  },
  /** The same chats on other computers, and the account: what can be asked is in electron/sync/sync.mjs. */
  sync: {
    act: (action, value) => ipcRenderer.invoke('sircode:sync', action, value),
    onChange: (listener) => {
      const handler = (_event, status) => listener(status)
      ipcRenderer.on('sircode:sync-status', handler)
      return () => ipcRenderer.removeListener('sircode:sync-status', handler)
    },
  },
  /** A notice for the app window, because the system did not take it. */
  onNotice: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:notice', handler)
    return () => ipcRenderer.removeListener('sircode:notice', handler)
  },
  /** A notification was clicked: show its chat. */
  onOpenChat: (listener) => {
    const handler = (_event, payload) => listener(payload.conversationId)
    ipcRenderer.on('sircode:open-chat', handler)
    return () => ipcRenderer.removeListener('sircode:open-chat', handler)
  },
  /** The sidebar's Files app: browse, read and preview workspace files. */
  files: {
    list: (folder) => ipcRenderer.invoke('sircode:files-list', folder),
    read: (file) => ipcRenderer.invoke('sircode:files-read', file),
    preview: (file) => ipcRenderer.invoke('sircode:files-preview', file),
    office: (file) => ipcRenderer.invoke('sircode:files-office', file),
    save: (file, change) => ipcRenderer.invoke('sircode:files-save', file, change),
    find: (text, base, chat) => ipcRenderer.invoke('sircode:files-find', text, base, chat),
    embed: (text, base, chat, exact) => ipcRenderer.invoke('sircode:files-embed', text, base, chat, exact),
    open: (text, base, chat) => ipcRenderer.invoke('sircode:files-open', text, base, chat),
    menu: (text, base, chat) => ipcRenderer.invoke('sircode:files-menu', text, base, chat),
    onProblem: (listener) => {
      const handler = (_event, payload) => listener(payload.message)
      ipcRenderer.on('sircode:files-problem', handler)
      return () => ipcRenderer.removeListener('sircode:files-problem', handler)
    },
    server: (file, base, chat) => ipcRenderer.invoke('sircode:files-server', file, base, chat),
    startServer: (file, chat, base) => ipcRenderer.invoke('sircode:files-start-server', file, chat, base),
  },
  /** The sidebar's Artifacts panel: pages, decks, documents and files. */
  artifacts: {
    list: () => ipcRenderer.invoke('sircode:artifacts-list'),
    create: (input) => ipcRenderer.invoke('sircode:artifact-create', input),
    import: (mode) => ipcRenderer.invoke('sircode:artifact-import', mode),
    open: (id) => ipcRenderer.invoke('sircode:artifact-open', id),
    reveal: (id) => ipcRenderer.invoke('sircode:artifact-reveal', id),
    remove: (id) => ipcRenderer.invoke('sircode:artifact-remove', id),
    exportPdf: (id) => ipcRenderer.invoke('sircode:artifact-export-pdf', id),
  },
  /** The sidebar's Diff app: read-only git status, log and patches. */
  git: {
    status: (folder) => ipcRenderer.invoke('sircode:git-status', folder),
    log: (folder, limit) => ipcRenderer.invoke('sircode:git-log', folder, limit),
    diff: (folder, options) => ipcRenderer.invoke('sircode:git-diff', folder, options),
  },
  /** The sidebar's Browser: a webview the agent's tools drive too. */
  web: {
    register: (id, chat, tab) => ipcRenderer.invoke('sircode:web-register', id, chat, tab),
    unregister: (id) => ipcRenderer.invoke('sircode:web-unregister', id),
    activate: (chat, tab) => ipcRenderer.invoke('sircode:web-active', chat, tab),
    show: (tabs) => ipcRenderer.invoke('sircode:web-shown', tabs),
    drop: (chat) => ipcRenderer.invoke('sircode:web-drop', chat),
    settings: (value) => ipcRenderer.invoke('sircode:web-settings', value),
    cursorDone: (id) => ipcRenderer.invoke('sircode:web-cursor-done', id),
    hideCursor: (chat) => ipcRenderer.invoke('sircode:web-cursor-hide', chat),
    clearData: (id, mode) => ipcRenderer.invoke('sircode:web-clear-data', id, mode),
  },
  /** Picking an element or drawing a region to comment on. */
  annotate: {
    capture: (rect) => ipcRenderer.invoke('sircode:capture-rect', rect),
    startWeb: (id, mode) => ipcRenderer.invoke('sircode:annotation-web-start', id, mode),
    readWeb: (id) => ipcRenderer.invoke('sircode:annotation-web-read', id),
    stopWeb: (id) => ipcRenderer.invoke('sircode:annotation-web-stop', id),
    frame: (url, mode) => ipcRenderer.invoke('sircode:annotation-frame', url, mode),
  },
  /** A page is wanted for a chat; the listener answers with its tab. */
  onWebOpen: (listener) => {
    const handler = (_event, { ask, ...payload }) => void ipcRenderer.invoke('sircode:web-opened', ask, listener(payload))
    ipcRenderer.on('sircode:web-open', handler)
    return () => ipcRenderer.removeListener('sircode:web-open', handler)
  },
  /** The window was minimised or hidden. */
  onWindowAway: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('sircode:window-away', handler)
    return () => ipcRenderer.removeListener('sircode:window-away', handler)
  },
  /** Hidden pages that may go. */
  onWebClose: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:web-close', handler)
    return () => ipcRenderer.removeListener('sircode:web-close', handler)
  },
  /** What a page says or asks, and what the person did with it. */
  onWebNotice: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:web-notice', handler)
    return () => ipcRenderer.removeListener('sircode:web-notice', handler)
  },
  answerWebNotice: (key, allow) => ipcRenderer.invoke('sircode:web-notice-answer', key, allow),
  clickWebNotice: (page, n) => ipcRenderer.invoke('sircode:web-notice-click', page, n),
  /** A page, or the person on it, asked for a link in a new tab. */
  onWebNewTab: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:web-new-tab', handler)
    return () => ipcRenderer.removeListener('sircode:web-new-tab', handler)
  },
  /** The agent is about to act on the page: glide the cursor there. */
  onWebCursor: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:web-cursor', handler)
    return () => ipcRenderer.removeListener('sircode:web-cursor', handler)
  },
  /** A preview the agent asked to open in the right sidebar. */
  onPreview: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:preview', handler)
    return () => ipcRenderer.removeListener('sircode:preview', handler)
  },
  /** The agent asked to close the preview and go back to the file list. */
  onPreviewClose: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:preview-close', handler)
    return () => ipcRenderer.removeListener('sircode:preview-close', handler)
  },
  /** The agent asked to reload the file in the preview. */
  onPreviewReload: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:preview-reload', handler)
    return () => ipcRenderer.removeListener('sircode:preview-reload', handler)
  },
  /** The shortcut that takes a screenshot of the window in front. */
  shot: {
    get: () => ipcRenderer.invoke('sircode:shot'),
    save: (shortcut) => ipcRenderer.invoke('sircode:shot-save', shortcut),
    recording: (on) => ipcRenderer.send('sircode:shot-recording', on),
    onPressed: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('sircode:shot-pressed', handler)
      return () => ipcRenderer.removeListener('sircode:shot-pressed', handler)
    },
  },
  /** A screenshot of the app that was in front when its shortcut was pressed. */
  onAppScreenshot: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('sircode:app-screenshot', handler)
    return () => ipcRenderer.removeListener('sircode:app-screenshot', handler)
  },
  /** Removing the app from this computer, where the system has no uninstaller for it. */
  uninstall: {
    kind: () => ipcRenderer.invoke('sircode:uninstall-kind'),
    run: (kinds) => ipcRenderer.invoke('sircode:uninstall', kinds),
  },
  /** New versions of the app (updates.mjs). */
  updates: {
    state: () => ipcRenderer.invoke('sircode:updates-state'),
    check: () => ipcRenderer.invoke('sircode:updates-check'),
    download: () => ipcRenderer.invoke('sircode:updates-download'),
    setAuto: (on) => ipcRenderer.invoke('sircode:updates-auto', on),
    install: () => ipcRenderer.invoke('sircode:updates-install'),
    onState: (listener) => {
      const handler = (_event, state) => listener(state)
      ipcRenderer.on('sircode:updates', handler)
      return () => ipcRenderer.removeListener('sircode:updates', handler)
    },
  },
  /** The sidebar's terminal: the same shells the agent's tools can use. */
  terminal: {
    open: (shell, cwd) => ipcRenderer.invoke('sircode:terminal-open', shell, cwd),
    write: (id, input) => ipcRenderer.invoke('sircode:terminal-write', id, input),
    snapshot: (id) => ipcRenderer.invoke('sircode:terminal-snapshot', id),
    setShell: (id, shell) => ipcRenderer.invoke('sircode:terminal-shell', id, shell),
    run: (cwd, command, file) => ipcRenderer.invoke('sircode:terminal-run', cwd, command, file),
    runs: () => ipcRenderer.invoke('sircode:terminal-runs'),
    stop: (id) => ipcRenderer.invoke('sircode:terminal-stop', id),
    close: (id) => ipcRenderer.invoke('sircode:terminal-close', id),
    /** Calls `listener` for every chunk a terminal prints; returns an unsubscribe. */
    onData: (listener) => {
      const handler = (_event, payload) => listener(payload)
      ipcRenderer.on('sircode:terminal-data', handler)
      return () => ipcRenderer.removeListener('sircode:terminal-data', handler)
    },
  },
})
