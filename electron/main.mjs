// Sir Code Desktop: the app in its own window, and the local file service the
// model's tools run against.
//
// The window shows the app exactly as the browser does, from the local server
// (started here when it is not already running), so there is one codebase. The
// file service lives in this process: it is the only part that touches the
// user's disk, and it is confined to the workspace folder chosen in the menu.

import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, safeStorage, screen, session, shell, systemPreferences, Tray, webContents } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  PORT as FILES_PORT,
  claimAgentService,
  closeUserTerminal,
  defaultWorkspace,
  hide,
  onTerminalOutput,
  openUserTerminal,
  startUserRun,
  stopAllRuns,
  stopUserRun,
  switchUserTerminalShell,
  isProtected,
  terminalSnapshot,
  userRuns,
  writeUserTerminal,
} from './agent-service.mjs'
import { READ_ANNOTATION, START_ANNOTATION, STOP_ANNOTATION, installAnnotation } from './annotation.mjs'
import { attachPaths, copyIntoWorkspace } from './attachments.mjs'
import { createChatPages } from './chatPages.mjs'
import { fileKind } from '../src/shared/fileKinds.ts'
import { createPathFinder, isNetwork } from './filePaths.mjs'
import { chatPlace } from '../src/shared/chatPlace.ts'
import { listView, officeView, readView, saveView } from './fileView.mjs'
import { createOpener, fileMenu } from './openWith.mjs'
import { createBackgroundSettings, followWork, HIDDEN, paintMark, QUIT, trayMark, trayTemplate, trayTip } from './background.mjs'
import { portTaken, serverStarted, whoHas } from './ourServer.mjs'
import { createVoicePanel } from './voicePanel.mjs'
import { createWindowGate, pageMenu } from './pageMenu.mjs'
import { createPageNotices } from './pageNotices.mjs'
import { connectChatGpt, moveChatGptHint } from './chatgpt-auth.mjs'
import { isFilePage, isSystemLink, pageAddress, watchGestures } from './webAddress.mjs'
import { createWebGuard, PAGE_SCRIPT, windowMay } from './webGuard.mjs'
import { keyEvent, webInput, within } from './webInput.mjs'
import { captureFront, windowKey } from './frontWindow.mjs'
import { portalShot } from './portalShot.mjs'
import { createShotShortcut, SHOT } from './shotShortcut.mjs'
import { activeWindowInfo, isWayland } from './activeWindow.mjs'
import { mkdir, writeFile } from './checkpoints.mjs'
import { APP_USER_MODEL_ID, chatInUrl, createNotifier, registerWithWindows } from './notifications.mjs'
import { createKeyStore } from './keyStore.mjs'
import { createProviderKeys } from './providerKeys.mjs'
import { ensureLocalKey, KEY_HEADER } from './local-key.mjs'
import { createSearchApis } from './search-apis.mjs'
import { killTree } from './tasks.mjs'
import { fullPath, shownPath, whichHome } from './resolvePaths.mjs'
import { isOwnAddress, OWN_ADDRESS } from './ownAddress.mjs'
import { PAGE_ROOM, shortText, snapshotText, snippetText } from '../src/shared/tools/pages.mjs'
import { APP_PORT, APP_ORIGINS, APP_URL, PACKED } from './appPlace.mjs'
import { backupBefore, bringChats, bringSettings, countChats, findSourceFolder, noteSourceFolder, sourceState } from './moveData.mjs'
import { startServer } from './server.mjs'
import { startAgain } from './startAgain.mjs'
import { KINDS, removalAsked, removeData } from './uninstallData.mjs'
import { installKind, REMOVE_APP, removeProgram } from './uninstallApp.mjs'
import { bundleOf, canReplace, createMacUpdater, isLoose } from './macUpdater.mjs'
import { addToMenu, canWrite, cleanEnv, dataHomeOf } from './linuxApp.mjs'
import { joinPaths, shellPath } from './shellPath.mjs'
import { createUpdates } from './updates.mjs'
import { keySession } from './window-key.mjs'
import { barOptions, followWindow, serveWindowBar } from './windowBar.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
if (process.env.APPIMAGE) cleanEnv(process.env)
// Before the rename the app's data folder was named after the package
// ("ai-chat"): search keys, the ChatGPT sign-in and the preview token live
// there. Keep using it, so the update loses none of them.
const legacyUserData = path.join(app.getPath('appData'), 'ai-chat')
if (existsSync(legacyUserData)) app.setPath('userData', legacyUserData)
const projectRoot = path.dirname(here)
/** Without it a copy run from its source folder shows Electron's own icon. */
const APP_ICON = path.join(here, 'assets', 'icon.png')
const OWN = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
const VERSION = OWN.version
/** What belongs to the installation itself, wherever the rest of the data is: the installer writes here too. */
const installData = path.join(app.getPath('appData'), 'Sir Code')
const userData = app.getPath('userData')
/** The database: beside the code of a source folder, in the person's data folder once installed. */
const stateFolder = PACKED ? path.join(userData, 'data') : sourceState(projectRoot)
/** Set when the uninstaller started this program to remove data; nothing else runs then. */
const removal = PACKED ? removalAsked(process.argv) : null
// The folder that goes must not be in use by this very program.
if (removal) app.setPath('userData', path.join(app.getPath('temp'), `sircode-removal-${process.pid}`))
// Before the first window or notification; see registerWithWindows.
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID)
// The person's Windows cursor (CurSir "sindrzi-blue"), converted once from
// their Arrow.cur and embedded here, so it never depends on the system theme.
const AGENT_CURSOR = `data:image/png;base64,${readFileSync(new URL('./assets/agent-cursor.png', import.meta.url)).toString('base64')}`

let service = null
let dev = null
let server = null
let workspace = process.env.SIRCODE_WORKSPACE || ''
let mainWindow = null
let quitting = false
let searchApis = null
let phone = null
let sync = null
const runningServers = new Map()

/** The system's key manager, for the keys of AI providers and search APIs. */
const systemKeys = createKeyStore()
const providerKeys = createProviderKeys({ keys: systemKeys, searchApis: () => getSearchApis(), userData: app.getPath('userData') })
/** Takes keys an earlier version left in files into the key manager. */
async function moveFileKeys() {
  for (const move of [() => getSearchApis().moveKeys(), () => moveChatGptHint({ userData: app.getPath('userData'), keys: systemKeys })])
    await move().catch(() => console.warn('[keys] some keys stay in their file for now'))
}

/** The paid search APIs, read lazily so the config file is only touched when used. */
function getSearchApis() {
  if (!searchApis) {
    searchApis = createSearchApis({
      filePath: path.join(app.getPath('userData'), 'search-apis.json'),
      fallback: webSearchTool,
      keys: systemKeys,
      log: (message) => console.log(message),
    })
  }
  return searchApis
}

const sendToWindow = (channel, payload) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  mainWindow.webContents.send(channel, payload)
  return true
}

const appWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)

const notifier = createNotifier({
  Notification,
  settingsFile: path.join(app.getPath('userData'), 'notifications.json'),
  isFocused: () => Boolean(appWindow()?.isFocused()),
  shownChat: () => chatInUrl(appWindow()?.webContents.getURL()),
  showInApp: (notice) => sendToWindow('sircode:notice', notice),
  flash: () => {
    const window = appWindow()
    if (window && !window.isFocused()) window.flashFrame(true)
  },
  open: (conversationId) => showWindow(conversationId),
  decide: (approvalId, decision) => askServer(`/approvals/${encodeURIComponent(approvalId)}`, { decision }),
})

// ---------------------------------------------------------------------------
// Going on without the window (background.mjs).

const background = createBackgroundSettings(path.join(app.getPath('userData'), 'background.json'))
/** Closed by the person: hidden, with the app going on in the tray. */
let windowClosed = false
/** Quitting needs no question any more: it was answered, or the system or an installer wants it. */
let sureToQuit = false
let tray = null
let work = null

/** The app's own API, as its page asks it. */
async function askServer(at, body) {
  const headers = { [KEY_HEADER]: await ensureLocalKey(), origin: new URL(APP_URL).origin, 'content-type': 'application/json' }
  const response = await fetch(new URL(`/api${at}`, APP_URL), { headers, signal: AbortSignal.timeout(10_000), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
  if (!response.ok) throw new Error(`The app answered ${response.status}.`)
  return response.json()
}

/** Brings the window back, on a chat when one is given. */
function showWindow(conversationId = null) {
  const window = appWindow()
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
  if (conversationId) sendToWindow('sircode:open-chat', { conversationId })
}

/** The page may rest while nobody sees it, unless something in it has to go on. */
const restPage = () => appWindow()?.webContents.setBackgroundThrottling(!voicePanel.talking() && !work?.replies().length)

function hideWindow(window) {
  const hide = () => {
    windowClosed = true
    window.hide()
    if (!background.read().notice) return
    const working = work?.replies().length
    void notifier.notice({
      title: "Sir Code's window is closed",
      body: working ? 'The agent goes on working. You are told when it is done or needs you.' : 'Sir Code goes on in the background, with your scheduled tasks. Open it from its icon by the clock.',
      buttons: [
        { text: 'Open', click: () => showWindow() },
        { text: 'Quit', click: () => app.quit() },
      ],
    })
  }
  // macOS would leave an empty full screen behind.
  if (window.isFullScreen()) {
    window.once('leave-full-screen', hide)
    window.setFullScreen(false)
  } else hide()
}

let askingToQuit = false
/** Quitting ends the replies, so it is asked while there are any. */
async function askToQuit(count) {
  if (askingToQuit) return
  askingToQuit = true
  const window = appWindow()
  const question = {
    type: 'warning',
    title: 'Sir Code',
    message: count === 1 ? 'A chat is still working. Quit anyway?' : `${count} chats are still working. Quit anyway?`,
    detail: 'Quitting stops the work. What is done so far stays, and you can continue it later. Only work in persistent mode goes on, at OpenAI. To let the rest go on too, only close the window.',
    buttons: ['Quit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  }
  try {
    const { response } = await (window?.isVisible() ? dialog.showMessageBox(window, question) : dialog.showMessageBox(question))
    if (response !== 0) return
    sureToQuit = true
    app.quit()
  } finally {
    askingToQuit = false
  }
}

const trayIcons = new Map()
/** The app's icon at the sizes screens need, with a dot while a chat works or waits. */
function trayIcon(mark) {
  if (!trayIcons.has(mark)) {
    const source = nativeImage.createFromPath(APP_ICON)
    const icon = nativeImage.createEmpty()
    const side = process.platform === 'darwin' ? 18 : 16
    for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) {
      const size = Math.round(side * scaleFactor)
      const bitmap = source.resize({ width: size, height: size, quality: 'best' }).toBitmap()
      icon.addRepresentation({ scaleFactor, dataURL: nativeImage.createFromBitmap(paintMark(bitmap, size, mark), { width: size, height: size }).toDataURL() })
    }
    trayIcons.set(mark, icon)
  }
  return trayIcons.get(mark)
}

function drawTray() {
  if (!tray || tray.isDestroyed()) return
  const replies = work?.replies() ?? []
  const update = updates?.state()
  tray.setImage(trayIcon(trayMark(replies)))
  tray.setToolTip(trayTip(replies))
  tray.setContextMenu(
    Menu.buildFromTemplate(
      trayTemplate({
        replies,
        update: update?.status === 'ready' ? update.latest : null,
        act: {
          open: showWindow,
          newChat: () => {
            showWindow()
            sendToWindow('sircode:new-chat', {})
          },
          stopAll: () => void Promise.allSettled(replies.map(({ conversationId }) => askServer('/chat/stop', { conversationId }))).then(() => work?.look()),
          install: () => void updates.install(),
          quit: () => app.quit(),
        },
      }),
    ),
  )
}

function openTray() {
  try {
    tray = new Tray(trayIcon(null))
    tray.on('click', () => {
      // macOS opens the menu with it.
      if (process.platform !== 'darwin') showWindow()
    })
  } catch (error) {
    // Some Linux desktops have none; starting Sir Code again brings the window back there.
    console.warn(`[tray] ${error?.message ?? error}`)
  }
  work = followWork({
    ask: askServer,
    changed: () => {
      drawTray()
      restPage()
    },
  })
  drawTray()
}

const voicePanel = createVoicePanel({
  BrowserWindow,
  screen,
  ipcMain,
  isAway: () => {
    const window = appWindow()
    return Boolean(window && !quitting && (windowClosed || window.isMinimized()))
  },
  tell: (deed) => sendToWindow('sircode:voice-do', deed),
  open: () => showWindow(),
})
ipcMain.on('sircode:voice-say', (event, voice) => {
  if (!fromApp(event)) return
  voicePanel.say(voice)
  restPage()
})

// Starting with the computer: only an installed copy, where the system has a switch for it.
const LOGIN = { args: [HIDDEN], ...(process.platform === 'win32' ? { name: APP_USER_MODEL_ID } : {}) }
const canStartAtLogin = PACKED && ['win32', 'darwin'].includes(process.platform)
const backgroundState = () => ({ ...background.read(), login: canStartAtLogin ? app.getLoginItemSettings(LOGIN).openAtLogin : null })
ipcMain.handle('sircode:background', (event) => (fromApp(event) ? backgroundState() : null))
ipcMain.handle('sircode:background-save', (event, changes) => {
  if (!fromApp(event)) return null
  background.save(changes)
  if (canStartAtLogin && typeof changes?.login === 'boolean') app.setLoginItemSettings({ ...LOGIN, openAtLogin: changes.login })
  return backgroundState()
})
/** The system started the app when the person signed in, so no window appears. */
const startsHidden = () => background.read().keep && (process.argv.includes(HIDDEN) || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin === true))

// The handful of tools that only the desktop shell can run: the clipboard and
// the right sidebar's file and folder previews.
/** The system's own key store. Fails where it has none, so nothing is kept that only looks sealed. */
const systemSeal = {
  // Without a keyring Linux would "encrypt" with a key everybody knows.
  available: async () => !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') && (await safeStorage.isAsyncEncryptionAvailable()),
  seal: async (text) => {
    if (!(await systemSeal.available())) throw new Error('This computer has no safe place for keys')
    return safeStorage.encryptStringAsync(text)
  },
  open: async (bytes) => {
    if (!(await systemSeal.available())) throw new Error('This computer has no safe place for keys')
    return (await safeStorage.decryptStringAsync(bytes)).result
  },
}

const host = {
  secrets: systemSeal,
  keys: providerKeys,
  clipboardRead: () => clipboard.readText(),
  clipboardWrite: (text) => clipboard.writeText(text),
  // Without a chat it is the person's own click, in the chat on screen.
  preview: (absolute, chat) => sendForChat('sircode:preview', chat, { path: absolute }),
  previewFolder: (absolute, chat) => sendForChat('sircode:preview', chat, { path: absolute, folder: true }),
  /** An own tool's folder, in the system's file manager. */
  showFolder: (absolute) => shell.showItemInFolder(path.join(absolute, 'tool.json')),
  previewClose: (chat) => sendForChat('sircode:preview-close', chat),
  previewReload: (chat) => sendForChat('sircode:preview-reload', chat),
  webSearch: (input) => getSearchApis().search(input),
  // The sidebar browser, driven by the agent's tools. Each call is about the page of its chat.
  webOpen: ofChat(webOpenTool, { restarts: true }),
  webNavigate: ofChat(webNavigateTool, { restarts: true }),
  webRead: onPage(webReadTool),
  webClick: onPage(webClickTool, { acts: true }),
  webType: onPage(webTypeTool, { acts: true }),
  webBack: onPage(webBackTool),
  webInfo: onPage(webInfoTool),
  webSnapshot: onPage(webSnapshotTool),
  webFind: onPage(webFindTool),
  webText: onPage(webTextTool),
  webHtml: onPage(webHtmlTool),
  webGet: onPage(webGetTool),
  webWait: onPage(webWaitTool),
  webPress: onPage(webPressTool, { acts: true }),
  webHover: onPage(webHoverTool),
  webScroll: onPage(webScrollTool),
  webSelect: onPage(webSelectTool, { acts: true }),
  webEval: onPage(webEvalTool),
  webConsole: onPage(webConsoleTool),
  webScreenshot: onPage(webScreenshotTool),
  webForward: onPage(webForwardTool),
  webReload: onPage(webReloadTool, { restarts: true }),
  notify: (title, body) => notifier.message(title, body),
  windowClosed: () => windowClosed,
  announce: async (notice) => {
    const result = await notifier.announce(notice)
    if (result.reason) console.log(`[notify] ${notice.kind}: ${result.reason}`)
  },
}

// ---------------------------------------------------------------------------
// The sidebar browser: a webview the person drives, and the agent drives too.
// Its cursor is drawn by the renderer, at the page coordinates of each click.

const browser = {
  humanizer: true,
  settings: { cursor: true, movement: true, humanizer: true, direction: true, shock: true, glow: true },
}
const cursorWaiters = new Map()
let cursorSeq = 0
// Console output and load failures per page, for the agent's checks.
const webDiagnostics = new Map()

/** Starts collecting what a page prints, once it is registered. */
const watchWeb = (contents) => {
  if (!contents || webDiagnostics.has(contents.id)) return
  const entry = { lines: [] }
  webDiagnostics.set(contents.id, entry)
  const { id } = contents
  guard.watch(contents)
  // Each page has a zoom of its own, also when another one shows the same site.
  contents.setZoomMode('isolated')
  if (opening.size) void guard.start(contents, false)
  contents.once('destroyed', () => {
    pages.unregister(id)
    guard.forget(id)
    webDiagnostics.delete(id)
    notices.drop(id)
  })
  // The picker is installed again after every navigation, so Ctrl+Shift+C
  // keeps working on a fresh page.
  const install = () => void installAnnotation(contents)
  contents.on('dom-ready', install)
  contents.on('did-finish-load', install)
  install()
  const record = (level, message, source = '', line = 0) => {
    entry.lines.push({ at: Date.now(), level, message: shortText(message, 2000, hide), source: String(source ?? ''), line })
    if (entry.lines.length > 200) entry.lines.shift()
  }
  contents.on('console-message', (_event, levelOrDetails, message, line, sourceId) => {
    // Electron 30+ passes a details object; older versions pass four values.
    if (levelOrDetails && typeof levelOrDetails === 'object') {
      record(levelOrDetails.level ?? 'info', levelOrDetails.message, levelOrDetails.sourceId, levelOrDetails.lineNumber)
    } else {
      const levels = ['debug', 'info', 'warning', 'error']
      record(levels[levelOrDetails] ?? 'info', message, sourceId, line)
    }
  })
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) entry.lines = []
  })
  contents.on('did-fail-load', (_event, code, description, validatedURL, isMainFrame) => {
    if (isMainFrame) record('error', `Load failed (${code}): ${description} — ${validatedURL}`)
  })
  contents.on('render-process-gone', (_event, details) => record('error', `Renderer process gone: ${details?.reason ?? 'unknown'}`))
  const openTab = (url, private_) => sendToWindow('sircode:web-new-tab', { id, url, private: private_ })
  const gate = createWindowGate()
  const clicked = watchGestures(contents)
  contents.on('context-menu', (_event, params) => {
    if (pages.hidden(id)) return
    const items = pageMenu(params, {
      openTab,
      load: (url) => void contents.loadURL(url).catch(() => {}),
      external: openOutside,
      copy: (text) => clipboard.writeText(text),
      copyImage: () => contents.copyImageAt(params.x, params.y),
      download: (url) => contents.downloadURL(url),
      edit: (action) => contents[action](),
      url: () => contents.getURL(),
      canGoBack: () => contents.navigationHistory.canGoBack(),
      canGoForward: () => contents.navigationHistory.canGoForward(),
      back: () => contents.navigationHistory.goBack(),
      forward: () => contents.navigationHistory.goForward(),
      reload: () => contents.reload(),
      inspect: (x, y) => contents.inspectElement(x, y),
    })
    Menu.buildFromTemplate(items).popup({ window: appWindow() ?? undefined })
  })
  try {
    contents.setWindowOpenHandler(({ url }) => {
      const way = gate(url, pages.agents(id), clicked())
      if (way === 'tab') openTab(url)
      else if (way === 'here') void contents.loadURL(url).catch(() => {})
      else if (way === 'system') openOutside(url)
      return { action: 'deny' }
    })
  } catch {
    /* the page may already be gone */
  }
}

/** A link for the person's own browser or mail program, and for no other. */
const openOutside = (url) => {
  if (isSystemLink(url)) void shell.openExternal(url).catch(() => {})
}

const webFor = (id) => {
  if (!Number.isFinite(id)) return null
  try {
    const contents = webContents.fromId(id)
    return contents && !contents.isDestroyed() ? contents : null
  } catch {
    return null
  }
}

const pages = createChatPages()
/** Pages an agent asked for that are not known yet. */
const opening = new Set()
/** Tabs whose page was closed to save memory. */
const closedTabs = new Set()
const notices = createPageNotices({ send: (notice) => sendToWindow('sircode:web-notice', notice), agents: (id) => pages.agents(id) })
/** The site of a frame that says something. As in Chrome, a frame of another site gets nothing. */
const fromPage = (event) => {
  const frame = event.senderFrame
  return webDiagnostics.has(event.sender.id) && frame && frame.origin === event.sender.mainFrame.origin ? frame.origin : null
}
const fromApp = (event) => event.sender === appWindow()?.webContents
ipcMain.on('sircode:page-notify-state', (event) => {
  const origin = fromPage(event)
  event.returnValue = origin ? notices.state(event.sender, origin) : 'denied'
})
ipcMain.handle('sircode:page-notify-ask', (event) => {
  const origin = fromPage(event)
  return origin ? notices.request(event.sender, origin) : 'denied'
})
ipcMain.on('sircode:page-notify', (event, note) => {
  const origin = fromPage(event)
  if (origin) notices.show(event.sender, origin, note)
})
ipcMain.handle('sircode:page-folder-waiting', (event) => {
  const origin = fromPage(event)
  return Boolean(origin) && guard.folderWaiting(event.sender, origin)
})
ipcMain.handle('sircode:page-folder-ask', (event) => {
  const origin = fromPage(event)
  return origin ? guard.askFolder(event.sender, origin) : false
})
ipcMain.handle('sircode:web-notice-answer', (event, key, allow) => void (fromApp(event) && notices.answer(key, allow)))
ipcMain.handle('sircode:web-notice-click', (event, page, n) => void (fromApp(event) && webDiagnostics.has(page) && webFor(page)?.mainFrame.framesInSubtree.forEach((frame) => frame.send('sircode:page-notify-click', n))))
const guard = createWebGuard({ agents: (id) => pages.agents(id) || (opening.size > 0 && !pages.ids().includes(id)), ask: notices.ask, tell: (id, text) => !pages.hidden(id) && notices.say(id, text) })
/** Each page follows whether an agent works in it or the person has it. */
const guardPages = () => {
  for (const id of pages.ids()) {
    const contents = webFor(id)
    if (contents) void (pages.agents(id) ? guard.start(contents, pages.hidden(id)) : guard.stop(contents))
  }
}
// A minimised or hidden window draws nothing, so its pages have no picture. It
// draws while a call runs and shortly after, for what the call set in motion.
let drawing = 0
const drawWhile = async (call) => {
  if (!drawing++) appWindow()?.webContents.setBackgroundThrottling(false)
  try {
    return await call()
  } finally {
    setTimeout(() => {
      if (!--drawing) appWindow()?.webContents.setBackgroundThrottling(true)
    }, 2000)
  }
}
/** Something for the tabs of a chat. An agent whose chat is not known, or deleted, never gets those of another. */
function sendForChat(channel, chat, payload = {}) {
  return chat !== '' && !pages.dropped(chat) && sendToWindow(channel, { ...payload, chat })
}
const asked = new Map()
let askSeq = 0
/** Asks the window for the tab of a chat's page, and opens it at `url` if that is given. */
const askForPage = (chat, url) =>
  new Promise((resolve) => {
    const ask = ++askSeq
    const answer = (tab) => {
      clearTimeout(timer)
      asked.delete(ask)
      resolve(tab ?? null)
    }
    const timer = setTimeout(answer, 5_000)
    asked.set(ask, answer)
    if (!sendForChat('sircode:web-open', chat, { url, ask })) answer(null)
  })
ipcMain.handle('sircode:web-opened', (_event, ask, tab) => void asked.get(ask)?.(tab))

/** The page of a tab, once it is ready. */
const pageOfTab = async (tab, timeout = 20_000) => {
  for (const end = Date.now() + timeout; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 50))) {
    const contents = webFor(pages.contents(tab))
    if (contents) return contents
  }
  return null
}
const pageOfChat = (chat) => webFor(pages.active(chat))
const closeUnneeded = () => {
  const tabs = pages.unneeded()
  if (!tabs.length) return
  tabs.forEach((tab) => closedTabs.add(tab))
  sendToWindow('sircode:web-close', { tabs })
}
let settling
/** A tool with the calling chat as its last argument. Calls of one chat run in order. */
function ofChat(tool, options) {
  return async (...args) => {
    const chat = args.at(-1)
    // What the page asked for meanwhile stands with the result, also with an error.
    const asked = () => {
      const id = pages.active(chat)
      return id === null ? '' : guard.take(id).map((line) => `\n${line}`).join('')
    }
    try {
      const result = await drawWhile(() => pages.inOrder(chat, () => tool(...args), options))
      return result + asked()
    } catch (error) {
      throw new Error(`${error?.message ?? error}${asked()}`)
    } finally {
      closeUnneeded()
      clearTimeout(settling)
      settling = setTimeout(guardPages, 61_000)
    }
  }
}
const CLOSED = 'This page was closed to save memory and loaded again. Form text, scroll position and session logins are gone.'
const LOADED = 'This page was loaded again. Form text and scroll position are gone.'
/**
 * A tool that works on the page the chat has. One that is not there any more
 * is loaded again first; a tool that `acts` leaves it at that, because the page
 * is not the one the agent knows.
 */
function onPage(tool, { acts = false, restarts = false } = {}) {
  return ofChat(async (...args) => {
    const chat = args.at(-1)
    let contents = pageOfChat(chat)
    let lost = ''
    if (!contents) {
      const found = await askForPage(chat)
      contents = found && (await pageOfTab(found.tab))
      if (contents) {
        pages.activate(chat, contents.id)
        lost = closedTabs.delete(found.tab) ? CLOSED : LOADED
        await firstLoad(contents)
      }
    }
    if (!contents) throw new Error('No browser page is open. Open one with web_open or web_navigate.')
    // Never the app itself, however the page got there.
    if (isOwnAddress(contents.getURL(), { look: true })) throw new Error(OWN_ADDRESS)
    // The person may look at any file here; the agent has tools that ask first.
    if (isFilePage(contents.getURL())) throw new Error('This page is a file of this computer that the person opened. Read it with read_file, or open another page with web_navigate.')
    await guard.start(contents, pages.hidden(contents.id))
    if (lost && acts) return `${lost} Nothing was done in it yet: look at the page, then call again.`
    const result = await tool(contents, ...args)
    return lost ? `${lost}\n${result}` : result
  }, { restarts })
}

/** Until a page that was just made has loaded, or gave up. False when its server did not answer. */
const firstLoad = async (contents) => {
  if (!contents.getURL() || contents.isLoading()) await waitLoad(contents)
  return !contents.isLoading() || !['', 'about:blank'].includes(contents.mainFrame.url)
}
/** False when the server did not answer: the page before is still there. */
const loadInWeb = async (contents, url) => {
  await guard.free(contents)
  let answered = false
  const arrives = () => (answered = true)
  contents.once('did-navigate', arrives)
  await new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      contents.removeListener('did-finish-load', finish)
      contents.removeListener('did-fail-load', finish)
      resolve()
    }
    const timer = setTimeout(finish, 15000)
    contents.once('did-finish-load', finish)
    // A download is not known as one until shortly after the load was given up.
    contents.loadURL(url).then(finish, () => setTimeout(finish, 300))
  })
  contents.removeListener('did-navigate', arrives)
  return answered || !contents.isLoading()
}

/**
 * Draws the agent's cursor inside the page itself: a DOM overlay above the
 * webview, which paints over anything the app window puts on top of it.
 * Returns how long the movement will take, in milliseconds.
 */
const pageCursor = async (contents, point, kind) => {
  const config = browser.settings
  if (!config.cursor) {
    await contents.executeJavaScript("(() => { const layer = document.getElementById('__sircode_agent_cursor'); if (layer) layer.style.display = 'none'; })()").catch(() => {})
    return 0
  }
  const script = `(() => {
    const SETTINGS = ${JSON.stringify(config)};
    const CURSOR = ${JSON.stringify(AGENT_CURSOR)};
    const TARGET = ${JSON.stringify({ x: Math.round(point.x), y: Math.round(point.y) })};
    const KIND = ${JSON.stringify(kind)};
    const ID = '__sircode_agent_cursor';
    let layer = document.getElementById(ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = ID;
      layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
      const style = document.createElement('style');
      style.textContent = '@keyframes sircode-cursor-shake{0%,100%{transform:translate(0,0)}20%{transform:translate(-2px,1px)}40%{transform:translate(2px,-1px)}60%{transform:translate(-1.5px,-1px)}80%{transform:translate(1px,1.5px)}}@keyframes sircode-cursor-glow{0%{opacity:.6;transform:scale(.55)}100%{opacity:0;transform:scale(1.6)}}.sircode-cursor-shake{animation:sircode-cursor-shake 240ms ease-out}.sircode-cursor-glow{animation:sircode-cursor-glow 420ms ease-out forwards}';
      layer.appendChild(style);
      const holder = document.createElement('div');
      holder.dataset.role = 'holder';
      holder.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;';
      const shake = document.createElement('div');
      shake.dataset.role = 'shake';
      // The pointer is the person's own cursor, 32px wide, with its real
      // hotspot (13,2 in the 64px source) sitting on the target point.
      const pointer = document.createElement('div');
      pointer.dataset.role = 'pointer';
      // Mirror around the hotspot, so a left-pointing cursor still has its
      // tip exactly on the target.
      pointer.style.cssText = 'position:absolute;left:-6.5px;top:-1px;width:32px;height:32px;transform-origin:6.5px 1px;background-image:url("' + CURSOR + '");background-size:100% 100%;background-repeat:no-repeat;filter:drop-shadow(0 1px 1px rgba(0,0,0,.3));';
      shake.appendChild(pointer);
      holder.appendChild(shake);
      layer.appendChild(holder);
      document.documentElement.appendChild(layer);
    }
    const holder = layer.querySelector('[data-role="holder"]');
    const shake = layer.querySelector('[data-role="shake"]');
    const pointer = layer.querySelector('[data-role="pointer"]');
    layer.style.display = 'block';
    const hasStart = layer.dataset.x !== '' && Number.isFinite(Number(layer.dataset.x)) && Number.isFinite(Number(layer.dataset.y));
    const start = hasStart
      ? { x: Number(layer.dataset.x), y: Number(layer.dataset.y) }
      : (() => {
          // First appearance: come in from a resting spot instead of popping
          // into existence on the target.
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 800;
          const away = TARGET.x < vw / 2 ? 1 : -1;
          return {
            x: Math.max(24, Math.min(vw - 24, TARGET.x + away * vw * (0.18 + Math.random() * 0.22))),
            y: Math.max(24, Math.min(vh - 24, TARGET.y + vh * (0.18 + Math.random() * 0.24))),
          };
        })();
    const dx = TARGET.x - start.x;
    const dy = TARGET.y - start.y;
    const distance = Math.hypot(dx, dy);
    const length = Math.max(1, distance);
    const nx = -dy / length;
    const ny = dx / length;
    const left = dx < -1 ? true : dx > 1 ? false : layer.dataset.left === '1';
    layer.dataset.left = left ? '1' : '0';
    if (pointer) {
      pointer.style.transform = left ? 'scaleX(-1)' : 'scaleX(1)';
      pointer.style.transition = SETTINGS.direction ? 'transform 140ms ease' : 'none';
    }
    const place = (x, y) => {
      holder.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      layer.dataset.x = String(x);
      layer.dataset.y = String(y);
    };
    place(start.x, start.y);
    const clickEffects = () => {
      if (SETTINGS.shock) {
        shake.classList.remove('sircode-cursor-shake');
        void shake.offsetWidth;
        shake.classList.add('sircode-cursor-shake');
        setTimeout(() => shake.classList.remove('sircode-cursor-shake'), 260);
      }
      if (SETTINGS.glow) {
        const glow = document.createElement('span');
        glow.className = 'sircode-cursor-glow';
        glow.style.cssText = 'position:absolute;left:' + (TARGET.x - 21) + 'px;top:' + (TARGET.y - 21) + 'px;width:42px;height:42px;border-radius:9999px;background:radial-gradient(circle,rgba(255,214,64,.42) 0%,rgba(255,214,64,.18) 55%,rgba(255,214,64,0) 72%);';
        layer.appendChild(glow);
        setTimeout(() => glow.remove(), 460);
      }
    };
    const duration = !SETTINGS.movement || distance < 1 || document.hidden ? 0 : Math.min(1600, Math.max(420, 280 + distance * 0.85));
    if (duration === 0) {
      place(TARGET.x, TARGET.y);
      if (KIND === 'click') clickEffects();
      return 0;
    }
    const startedAt = performance.now();
    // A hand does not travel in a straight line: accelerate out of rest, bow
    // slightly to one side, then settle onto the target without overshooting.
    const bend = (Math.random() < 0.5 ? -1 : 1) * Math.min(130, Math.max(20, distance * 0.24)) * (0.6 + Math.random() * 0.7);
    const c1x = start.x + dx * 0.22 + nx * bend;
    const c1y = start.y + dy * 0.22 + ny * bend;
    const c2x = start.x + dx * 0.74 + nx * bend * 0.35;
    const c2y = start.y + dy * 0.74 + ny * bend * 0.35;
    const tremor = Math.min(2.6, 0.5 + distance * 0.004);
    const tick = (now) => {
      const t = Math.min(1, (now - startedAt) / duration);
      const e = t * t * (3 - 2 * t);
      const m = 1 - e;
      const x = m * m * m * start.x + 3 * m * m * e * c1x + 3 * m * e * e * c2x + e * e * e * TARGET.x;
      const y = m * m * m * start.y + 3 * m * m * e * c1y + 3 * m * e * e * c2y + e * e * e * TARGET.y;
      // A fading tremor reads as a hand, not a sprite sliding on rails.
      const drift = Math.sin(t * Math.PI * 7 + 0.6) * tremor * (1 - t);
      place(x + nx * drift, y + ny * drift);
      if (t < 1) return undefined;
      clearInterval(timer);
      place(TARGET.x, TARGET.y);
      if (KIND === 'click') clickEffects();
      return undefined;
    };
    // A slightly slower clock than a screen refresh keeps the path smooth even
    // in an occluded window, where animation frames stop.
    const timer = setInterval(tick, 12);
    return duration;
  })()`
  const duration = await contents.executeJavaScript(script).catch(() => 0)
  return typeof duration === 'number' ? duration : 0
}

/** Asks the renderer to glide its cursor to the spot; resolves when it is there. */
const cursorCommand = (payload) =>
  new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) return resolve(false)
    const id = ++cursorSeq
    cursorWaiters.set(id, resolve)
    mainWindow.webContents.send('sircode:web-cursor', { ...payload, id })
    setTimeout(() => {
      const waiter = cursorWaiters.get(id)
      if (!waiter) return
      cursorWaiters.delete(id)
      waiter(false)
    }, 4000)
  })

/** Where an element is on the page, in CSS pixels, plus the page's size. */
const locatePoint = async (contents, input) => {
  const x = Number(input.x)
  const y = Number(input.y)
  if (Number.isFinite(x) && Number.isFinite(y)) {
    const screen = await contents.executeJavaScript('({ width: window.innerWidth, height: window.innerHeight })').catch(() => ({ width: 800, height: 600 }))
    return { x, y, width: screen.width, height: screen.height, tag: 'point', label: `${Math.round(x)}, ${Math.round(y)}` }
  }
  const selector = JSON.stringify(String(input.selector ?? ''))
  const text = JSON.stringify(String(input.text ?? ''))
  const script = `(() => {
    const selector = ${selector};
    const text = ${text};
    let el = null;
    if (selector) el = document.querySelector(selector);
    if (!el && text) {
      const wanted = text.trim().toLowerCase();
      const candidates = [...document.querySelectorAll('a,button,[role="button"],input[type="submit"],input[type="button"],label,summary,select,textarea')];
      el = candidates.find((node) => ((node.innerText || node.value || '') + '').trim().toLowerCase().includes(wanted)) || null;
    }
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = el.getBoundingClientRect();
    return {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      width: window.innerWidth,
      height: window.innerHeight,
      tag: el.tagName.toLowerCase(),
      label: ((el.innerText || el.value || el.getAttribute('aria-label') || el.tagName) + '').trim().slice(0, ${PAGE_ROOM}),
    };
  })()`
  const found = await contents.executeJavaScript(script).catch(() => null)
  return found && { ...found, label: shortText(found.label, 120, hide) }
}

/** Moves the cursor there, then clicks at that point. Answers what the agent has to know about it. */
const clickPoint = async (contents, point) => {
  const jitter = browser.humanizer ? () => (Math.random() - 0.5) * 6 : () => 0
  const duration = await pageCursor(contents, point, 'click')
  if (duration > 0) await new Promise((resolve) => setTimeout(resolve, duration + 60))
  const x = Math.max(0, Math.min(point.width - 1, Math.round(point.x + jitter())))
  const y = Math.max(0, Math.min(point.height - 1, Math.round(point.y + jitter())))
  if (browser.humanizer) await new Promise((resolve) => setTimeout(resolve, 40 + Math.random() * 90))
  return await guard.withFocus(contents, () => webInput.click(contents, x, y))
}

/** Opens an address in the page of a chat, or for the person in the chat on screen. */
const openWeb = async (address, chat) => {
  const ask = {}
  if (chat) opening.add(ask)
  try {
    const opened = await askForPage(chat, address)
    const contents = opened && (await pageOfTab(opened.tab))
    if (!contents) throw new Error('The browser panel did not open.')
    closedTabs.delete(opened.tab)
    if (chat) {
      pages.activate(chat, contents.id)
      await guard.start(contents, pages.hidden(contents.id))
    }
    // A new tab starts at the address by itself.
    const answered = opened.fresh ? await firstLoad(contents) : await loadInWeb(contents, address)
    return { contents, answered }
  } finally {
    opening.delete(ask)
  }
}

const SILENT = (address) => `${address} has not answered in 15 seconds, so nothing was opened yet. It is still being tried: web_info waits for it a while longer. Check that the server runs, or open something else.`

async function webOpenTool(url, chat) {
  const address = pageAddress(url)
  const { contents, answered } = await openWeb(address, chat)
  if (!answered) return SILENT(address)
  const title = contents.getTitle()
  return `Opened ${address} in the browser panel${title ? ` — “${title}”` : ''}.`
}

async function webReadTool(contents) {
  const page = await contents.executeJavaScript('({ text: document.body ? document.body.innerText : "", title: document.title, url: location.href })').catch(() => null)
  if (!page) throw new Error('The page could not be read.')
  const text = String(page.text ?? '').trim()
  return [`Page: ${page.title || '(untitled)'}`, `URL: ${page.url}`, '', text ? shortText(text, 20_000, hide) : '(no text on the page)'].join('\n')
}

async function webClickTool(contents, input) {
  const point = await locatePoint(contents, input)
  if (!point) throw new Error(`Nothing on the page matched ${input.selector ? `“${input.selector}”` : `“${input.text}”`}.`)
  const note = await clickPoint(contents, point)
  return `Clicked the ${point.tag} “${point.label}”.${note && ` ${note}`}`
}

async function webTypeTool(contents, input) {
  const text = typeof input.text === 'string' ? input.text : ''
  if (!text) throw new Error('Nothing to type: text is empty.')
  const point = await locatePoint(contents, { selector: input.selector })
  if (!point) throw new Error(`Nothing on the page matched “${input.selector}”.`)
  const duration = await pageCursor(contents, point, 'move')
  if (duration > 0) await new Promise((resolve) => setTimeout(resolve, duration + 40))
  // Selected in the page itself: a Ctrl+A sent as a key can come after the text.
  await contents.executeJavaScript(`(() => {
    const el = document.querySelector(${JSON.stringify(String(input.selector))});
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    if (typeof el.select === 'function') el.select();
    else document.execCommand('selectAll');
  })()`).catch(() => {})
  await webInput.text(contents, text)
  if (input.submit !== false) await webInput.key(contents, keyEvent('Enter'))
  return `Typed ${text.length} characters into ${input.selector}${input.submit !== false ? ' and pressed Enter' : ''}.`
}

/** Resolves when the page has loaded, or after the deadline. */
const waitLoad = (contents, timeout = 15000) =>
  new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      contents.removeListener('did-finish-load', finish)
      contents.removeListener('did-fail-load', finish)
      resolve()
    }
    const timer = setTimeout(finish, timeout)
    contents.once('did-finish-load', finish)
    contents.once('did-fail-load', finish)
  })

async function webBackTool(contents) {
  const canGoBack = contents.navigationHistory?.canGoBack?.() ?? contents.canGoBack?.()
  if (!canGoBack) return 'There is nowhere to go back to.'
  const loaded = waitLoad(contents)
  contents.goBack()
  await loaded
  return `Went back to ${contents.getURL()}${contents.getTitle() ? ` — “${contents.getTitle()}”` : ''}.`
}

async function webNavigateTool(url, chat) {
  const address = pageAddress(url)
  const contents = pageOfChat(chat)
  if (!contents) return await webOpenTool(address, chat)
  await guard.start(contents, pages.hidden(contents.id))
  if (!(await loadInWeb(contents, address))) return SILENT(address)
  const actual = contents.getURL() || address
  return `Navigated to ${actual}${contents.getTitle() ? ` — “${contents.getTitle()}”` : ''}.`
}

async function webInfoTool(contents) {
  const page = await contents
    .executeJavaScript(
      `({ title: document.title, url: location.href, readyState: document.readyState, width: innerWidth, height: innerHeight, scrollX, scrollY, scrollHeight: document.documentElement.scrollHeight, scrollWidth: document.documentElement.scrollWidth, links: document.links.length, forms: document.forms.length, images: document.images.length })`,
    )
    .catch(() => null)
  if (!page) throw new Error('The page could not be read.')
  const canBack = contents.navigationHistory?.canGoBack?.() ?? contents.canGoBack?.()
  const canForward = contents.navigationHistory?.canGoForward?.() ?? contents.canGoForward?.()
  return [
    `Title: ${page.title || '(untitled)'}`,
    `URL: ${page.url}`,
    `Ready: ${page.readyState}`,
    `Viewport: ${page.width}×${page.height}; page ${page.scrollWidth}×${page.scrollHeight}; scroll ${Math.round(page.scrollX)},${Math.round(page.scrollY)}`,
    `History: back ${canBack ? 'yes' : 'no'}, forward ${canForward ? 'yes' : 'no'}`,
    `Content: ${page.links} links, ${page.forms} forms, ${page.images} images`,
    `Loading: ${contents.isLoading() ? 'yes' : 'no'}`,
  ].join('\n')
}

async function webSnapshotTool(contents, input = {}) {
  const limit = Math.max(10, Math.min(300, Number(input.max_elements) || 120))
  const page = await contents
    .executeJavaScript(`(() => {
    const LIMIT = ${limit};
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.01;
    };
    const selectorFor = (el) => {
      if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
      for (const attr of ['data-testid', 'name', 'aria-label', 'placeholder']) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        const candidate = el.tagName.toLowerCase() + '[' + attr + '=' + JSON.stringify(value) + ']';
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      }
      const parts = [];
      let node = el;
      while (node && node.nodeType === 1 && parts.length < 6) {
        let part = node.tagName.toLowerCase();
        if (node.id) {
          parts.unshift('#' + CSS.escape(node.id));
          break;
        }
        const parent = node.parentElement;
        if (parent) {
          const same = [...parent.children].filter((child) => child.tagName === node.tagName);
          if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
        }
        parts.unshift(part);
        // A bare tag is unique only for this page state; keep enough context.
        if (parts.length >= 2 && document.querySelectorAll(parts.join(' > ')).length === 1) return parts.join(' > ');
        node = parent;
      }
      return parts.join(' > ');
    };
    const nodes = [...document.querySelectorAll('a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="checkbox"],[role="tab"],[role="menuitem"],[contenteditable="true"]')];
    const items = [];
    const seen = new Set();
    for (const el of nodes) {
      if (!visible(el)) continue;
      const selector = selectorFor(el);
      if (!selector || seen.has(selector)) continue;
      seen.add(selector);
      const rect = el.getBoundingClientRect();
      const text = ((el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '') + '').replace(/\\s+/g, ' ').trim().slice(0, ${PAGE_ROOM});
      const value = el.tagName !== 'BUTTON' && el.tagName !== 'A' && 'value' in el ? String(el.value).slice(0, ${PAGE_ROOM}) : undefined;
      items.push({ selector, tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || undefined, text, value, href: el.getAttribute('href') || undefined, disabled: Boolean(el.disabled) || undefined, checked: el.type === 'checkbox' || el.type === 'radio' ? Boolean(el.checked) : undefined, x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), width: Math.round(rect.width), height: Math.round(rect.height) });
      if (items.length >= LIMIT) break;
    }
    const headings = [...document.querySelectorAll('h1,h2,h3')].filter(visible).slice(0, 25).map((node) => node.tagName.toLowerCase() + ': ' + ((node.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, ${PAGE_ROOM})));
    return { title: document.title, url: location.href, viewport: { width: innerWidth, height: innerHeight }, scroll: { x: scrollX, y: scrollY }, headings, items, truncated: nodes.length > items.length };
  })()`)
    .catch(() => null)
  if (!page) throw new Error('The page could not be read.')
  return snapshotText(page, hide)
}

async function webFindTool(contents, input = {}) {
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (!query) throw new Error('Some text to find is required.')
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  const max = Math.max(1, Math.min(100, Number(input.max_results) || 20))
  const page = await contents
    .executeJavaScript(
      `(() => {
        const query = ${JSON.stringify(query)};
        const selector = ${JSON.stringify(selector)};
        const max = ${max};
        const root = selector ? document.querySelector(selector) : document.body;
        if (!root) return null;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const hits = [];
        const wanted = query.toLowerCase();
        let node = walker.nextNode();
        while (node && hits.length < max) {
          const value = node.nodeValue || '';
          const lower = value.toLowerCase();
          let from = 0;
          while (hits.length < max) {
            const index = lower.indexOf(wanted, from);
            if (index < 0) break;
            const parent = node.parentElement;
            hits.push({
              before: value.slice(Math.max(0, index - ${PAGE_ROOM}), index),
              hit: value.slice(index, index + wanted.length),
              after: value.slice(index + wanted.length, index + wanted.length + ${PAGE_ROOM}),
              tag: parent ? parent.tagName.toLowerCase() : '',
              id: parent && parent.id ? parent.id : '',
            });
            from = index + wanted.length;
          }
          node = walker.nextNode();
        }
        return { count: hits.length, hits, url: location.href };
      })()`,
    )
    .catch(() => null)
  if (!page) throw new Error(selector ? `Nothing on the page matched “${selector}”.` : 'The page could not be read.')
  if (!page.count) return `No text on ${page.url} contains “${query}”.`
  return [
    `Found ${page.count}${page.count >= max ? '+' : ''} match${page.count === 1 ? '' : 'es'} for “${query}”${selector ? ` in ${selector}` : ''}:`,
    ...page.hits.map((hit, index) => `${index + 1}. <${hit.tag}${hit.id ? `#${hit.id}` : ''}> …${snippetText(hit, hide)}…`),
  ].join('\n')
}

async function webTextTool(contents, input = {}) {
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  const max = Math.max(200, Math.min(50_000, Number(input.max_chars) || 20_000))
  const page = await contents
    .executeJavaScript(
      `(() => {
        const selector = ${JSON.stringify(selector)};
        const el = selector ? document.querySelector(selector) : document.body;
        if (selector && !el) return null;
        return { title: document.title, url: location.href, text: ((el && el.innerText) || '') };
      })()`,
    )
    .catch(() => null)
  if (!page) throw new Error(selector ? `Nothing on the page matched “${selector}”.` : 'The page could not be read.')
  const text = page.text.trim()
  return [`Text of ${selector || 'the page'}: ${page.title || '(untitled)'} — ${page.url}`, '', text ? shortText(text, max, hide) + (text.length > max ? '\n… [cut]' : '') : '(no text)'].join('\n')
}

async function webHtmlTool(contents, input = {}) {
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  const max = Math.max(200, Math.min(80_000, Number(input.max_chars) || 30_000))
  const page = await contents
    .executeJavaScript(
      `(() => {
        const selector = ${JSON.stringify(selector)};
        const el = selector ? document.querySelector(selector) : document.documentElement;
        if (selector && !el) return null;
        return { url: location.href, html: el ? el.outerHTML : '' };
      })()`,
    )
    .catch(() => null)
  if (!page) throw new Error(selector ? `Nothing on the page matched “${selector}”.` : 'The page could not be read.')
  return [`HTML of ${selector || 'the page'} — ${page.url}`, '', shortText(page.html, max, hide) + (page.html.length > max ? '\n… [cut]' : '')].join('\n')
}

async function webGetTool(contents, input = {}) {
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  if (!selector) throw new Error('A selector is required.')
  const page = await contents
    .executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          tag: el.tagName.toLowerCase(),
          text: ((el.innerText || '')).trim().slice(0, ${PAGE_ROOM}),
          value: 'value' in el ? String(el.value).slice(0, ${PAGE_ROOM}) : undefined,
          checked: el.type === 'checkbox' || el.type === 'radio' ? Boolean(el.checked) : undefined,
          disabled: Boolean(el.disabled),
          attributes: [...el.attributes].map((attr) => [attr.name, attr.value]),
          visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none',
          box: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
        };
      })()`,
    )
    .catch(() => null)
  if (!page) throw new Error(`Nothing on the page matched “${selector}”.`)
  const attrs = page.attributes.length ? page.attributes.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(' ') : '(none)'
  return [
    `Element ${selector}: <${page.tag}>`,
    `Text: ${shortText(page.text, 500, hide) || '(empty)'}`,
    ...(page.value === undefined ? [] : [`Value: ${shortText(page.value, 500, hide) || '(empty)'}`]),
    ...(page.checked === undefined ? [] : [`Checked: ${page.checked}`]),
    `Disabled: ${page.disabled}`,
    `Visible: ${page.visible}`,
    `Box: ${page.box.x},${page.box.y} ${page.box.width}×${page.box.height}`,
    `Attributes: ${attrs}`,
  ].join('\n')
}

async function webWaitTool(contents, input = {}) {
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  const urlIncludes = typeof input.url_includes === 'string' ? input.url_includes.trim() : ''
  if (!selector && !text && !urlIncludes) throw new Error('Give a selector, text or url_includes to wait for.')
  const timeout = Math.max(100, Math.min(20_000, Number(input.timeout_ms) || 5000))
  const gone = input.gone === true
  const started = Date.now()
  const probe = `(() => {
    const selector = ${JSON.stringify(selector)};
    const text = ${JSON.stringify(text.toLowerCase())};
    const urlIncludes = ${JSON.stringify(urlIncludes.toLowerCase())};
    const el = selector ? document.querySelector(selector) : null;
    return {
      url: location.href,
      title: document.title,
      selector: selector ? Boolean(el) : null,
      text: text ? ((document.body && document.body.innerText) || '').toLowerCase().includes(text) : null,
      urlMatch: urlIncludes ? location.href.toLowerCase().includes(urlIncludes) : null,
    };
  })()`
  let state = null
  while (Date.now() - started <= timeout) {
    state = await contents.executeJavaScript(probe).catch(() => null)
    if (state) {
      const conditions = [state.selector, state.text, state.urlMatch].filter((value) => value !== null)
      const matched = gone ? conditions.every((value) => value === false) : conditions.every(Boolean)
      if (matched) {
        const what = [selector && `selector “${selector}”`, text && `text “${text}”`, urlIncludes && `URL containing “${urlIncludes}”`].filter(Boolean).join(', ')
        return `${gone ? 'Gone' : 'Found'}: ${what} (${Date.now() - started} ms).\nURL: ${state.url}\nTitle: ${state.title}`
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const what = [selector && `selector “${selector}”`, text && `text “${text}”`, urlIncludes && `URL containing “${urlIncludes}”`].filter(Boolean).join(', ')
  throw new Error(`Timed out after ${timeout} ms waiting for ${what}${gone ? ' to be gone' : ''}. Current URL: ${state?.url ?? 'unknown'}.`)
}

async function webPressTool(contents, input = {}) {
  const key = typeof input.key === 'string' ? input.key.trim() : ''
  if (!key) throw new Error('A key is required, e.g. "Enter", "Tab", "Escape" or "a".')
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  const modifiers = Array.isArray(input.modifiers) ? input.modifiers.map((value) => String(value).toLowerCase()).filter((value) => ['control', 'shift', 'alt', 'meta'].includes(value)) : []
  const event = keyEvent(key, modifiers)
  if (!event) throw new Error(`Unknown key “${key}”. Use a single character or one of Enter, Tab, Escape, Backspace, Delete, arrows, Home, End, PageUp, PageDown, Space.`)
  if (selector) {
    const focused = await contents.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); return document.activeElement === el || el.contains(document.activeElement); })()`).catch(() => false)
    if (!focused) throw new Error(`Nothing on the page matched “${selector}” to focus.`)
  }
  if (key.length === 1 && !modifiers.length) await webInput.text(contents, key)
  else await guard.withFocus(contents, () => webInput.key(contents, event))
  return `Pressed ${modifiers.length ? `${modifiers.join('+')}+` : ''}${key}${selector ? ` in ${selector}` : ''}.`
}

async function webHoverTool(contents, input = {}) {
  const point = await locatePoint(contents, input)
  if (!point) throw new Error('Nothing on the page matched the element to hover.')
  const duration = await pageCursor(contents, point, 'move')
  if (duration > 0) await new Promise((resolve) => setTimeout(resolve, duration + 40))
  contents.sendInputEvent({ type: 'mouseMove', x: Math.round(point.x), y: Math.round(point.y) })
  return `Hovered ${point.tag} “${point.label}” at ${point.x},${point.y}.`
}

async function webScrollTool(contents, input = {}) {
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  const direction = typeof input.direction === 'string' ? input.direction.toLowerCase() : 'down'
  // 0 when none is given, which the page takes as most of its own height or width.
  const amount = Math.max(0, Math.min(20_000, Number(input.amount) || 0))
  const page = await contents
    .executeJavaScript(
      `(() => {
        const selector = ${JSON.stringify(selector)};
        const direction = ${JSON.stringify(direction)};
        const amount = ${amount};
        if (selector) {
          const el = document.querySelector(selector);
          if (!el) return null;
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        } else {
          const step = amount || Math.round(innerHeight * 0.8);
          const left = amount || Math.round(innerWidth * 0.8);
          if (direction === 'up') scrollBy(0, -step);
          else if (direction === 'top') scrollTo(0, 0);
          else if (direction === 'bottom') scrollTo(0, document.documentElement.scrollHeight);
          else if (direction === 'left') scrollBy(-left, 0);
          else if (direction === 'right') scrollBy(left, 0);
          else scrollBy(0, step);
        }
        return { x: scrollX, y: scrollY, height: document.documentElement.scrollHeight, viewport: innerHeight };
      })()`,
    )
    .catch(() => null)
  if (!page) throw new Error(`Nothing on the page matched “${selector}”.`)
  return `Scrolled${selector ? ` to ${selector}` : ` ${direction}`}; now at ${Math.round(page.y)} of ${Math.max(0, page.height - page.viewport)} (x ${Math.round(page.x)}).`
}

async function webSelectTool(contents, input = {}) {
  const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
  if (!selector) throw new Error('A selector for the <select> is required.')
  const value = typeof input.value === 'string' ? input.value : null
  const label = typeof input.label === 'string' ? input.label : null
  const index = Number.isFinite(Number(input.index)) ? Number(input.index) : null
  if (value === null && label === null && index === null) throw new Error('Give a value, label or index to select.')
  const page = await contents
    .executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el || el.tagName !== 'SELECT') return { error: 'not a select' };
        const value = ${JSON.stringify(value)};
        const label = ${JSON.stringify(label)};
        const index = ${JSON.stringify(index)};
        let choice = -1;
        if (value !== null) choice = [...el.options].findIndex((option) => option.value === value);
        if (choice < 0 && label !== null) choice = [...el.options].findIndex((option) => option.text.trim().toLowerCase() === label.trim().toLowerCase());
        if (choice < 0 && index !== null) choice = index;
        if (choice < 0 || choice >= el.options.length) return { error: 'no option', options: [...el.options].slice(0, 20).map((option) => ({ value: option.value, label: option.text.trim() })) };
        el.selectedIndex = choice;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { value: el.value, label: el.options[choice] ? el.options[choice].text.trim() : '' };
      })()`,
    )
    .catch(() => null)
  if (!page) throw new Error(`Nothing on the page matched “${selector}”.`)
  if (page.error === 'not a select') throw new Error(`“${selector}” is not a <select> element.`)
  if (page.error === 'no option') throw new Error(`No option matched. Available: ${(page.options ?? []).map((option) => `${option.value} (${option.label})`).join(', ')}`)
  return `Selected “${page.label}” (value ${JSON.stringify(page.value)}).`
}

async function webEvalTool(contents, input = {}) {
  const code = typeof input.code === 'string' ? input.code.trim() : ''
  if (!code) throw new Error('Some JavaScript code is required.')
  let result
  try {
    // The page's own context: useful for checks and for reading app state.
    result = await contents.executeJavaScript(`(async () => { ${code} })()`, true)
  } catch (error) {
    throw new Error(`The page threw: ${shortText(error?.message ?? error, 2000, hide)}`)
  }
  const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
  if (text === undefined) return 'The code ran and returned nothing.'
  return `Result:\n${shortText(text, 30_000, hide)}${String(text).length > 30_000 ? '\n… [cut]' : ''}`
}

async function webConsoleTool(contents, input = {}) {
  const entry = webDiagnostics.get(contents.id)
  const limit = Math.max(1, Math.min(200, Number(input.limit) || 50))
  const lines = entry?.lines ?? []
  if (input.clear === true) entry && (entry.lines = [])
  if (!lines.length) return 'No console messages or load errors since the page opened.'
  const errors = lines.filter((line) => line.level === 'error' || line.level === 'warning').length
  const shown = lines.slice(-limit)
  return [
    `Console: ${lines.length} message${lines.length === 1 ? '' : 's'} (${errors} error/warning), showing the last ${shown.length}:`,
    ...shown.map((line) => `${new Date(line.at).toISOString().slice(11, 19)} ${line.level.toUpperCase().padEnd(7)} ${line.message}${line.source ? ` (${line.source}${line.line ? `:${line.line}` : ''})` : ''}`),
  ].join('\n')
}

async function webScreenshotTool(contents, input, chat) {
  // The last click or load may still be on its way to the picture.
  await new Promise((resolve) => setTimeout(resolve, 120))
  // capturePage refuses a page that is not on screen; the protocol can still
  // capture it, so try that first and fall back to the simple call.
  const shot = await within(10_000, contents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true }))
  const image = shot?.data ? nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')) : await within(5_000, contents.capturePage())
  if (!image) throw new Error('The page could not be captured. Try again, or reload it with web_reload.')
  const { width, height } = image.getSize()
  if (!width || !height) throw new Error('The page could not be captured.')
  const requested = typeof input.path === 'string' && input.path.trim() ? input.path.trim() : ''
  const place = chatPlace(chat)
  const relative = requested || `${place ?? '.sircode'}/screenshots/page-${new Date().toISOString().replace(/[:.]/g, '-')}.png`
  const unclear = whichHome(workspace, relative, app.getPath('home'))
  if (unclear) throw new Error(unclear)
  const target = fullPath(workspace, relative, app.getPath('home'))
  const rel = path.relative(workspace, target)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Screenshots must be saved inside the workspace folder.')
  if (isProtected(workspace, target)) throw new Error('Sir Code keeps its own things there. Save the screenshot somewhere else in the workspace folder.')
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, image.toPNG())
  host.preview(target, chat)
  // Whole, because the chat may work in another folder.
  return `Saved ${requested ? shownPath(rel.split(path.sep).join('/')) : target.split(path.sep).join('/')} (${width}×${height}) and showed it in the sidebar preview.`
}

async function webForwardTool(contents) {
  const canGoForward = contents.navigationHistory?.canGoForward?.() ?? contents.canGoForward?.()
  if (!canGoForward) return 'There is nowhere to go forward to.'
  const loaded = waitLoad(contents)
  contents.goForward()
  await loaded
  return `Went forward to ${contents.getURL()}.`
}

async function webReloadTool(contents) {
  const url = contents.getURL()
  if (await guard.free(contents)) await loadInWeb(contents, url)
  else {
    const loaded = waitLoad(contents)
    contents.reload()
    await loaded
  }
  return `Reloaded ${contents.getURL()}${contents.getTitle() ? ` — “${contents.getTitle()}”` : ''}.`
}

// Web search in a window that is never shown: no tab, no sidebar, no history
// in the person's browser. It uses its own in-memory session, so the user's
// cookies never leak in, and a normal Chrome user agent so the results page is
// the one people see. The agent only supplies the query; everything else —
// consent, result extraction and unwrapping redirect links — happens here.
const SEARCH_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

/** Reads the result cards from Google's results page. Runs in the hidden page. */
const extractSearchResults = (max) => {
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim()
  const direct = (anchor) => {
    try {
      // Google wraps result links in /goto?url=<opaque>, but its ping URL still
      // carries the real destination.
      const ping = anchor.getAttribute('ping')
      if (ping) {
        const target = new URL(ping, location.href).searchParams.get('url')
        if (target && /^https?:/i.test(target)) return target
      }
      const url = new URL(anchor.href, location.href)
      if (/(^|\.)google\./.test(url.hostname) && url.pathname === '/url') {
        const target = url.searchParams.get('q') || url.searchParams.get('url')
        if (target && /^https?:/i.test(target)) return target
      }
      // Newer result pages use /goto?url=<opaque>; keep the absolute redirect
      // and resolve it after the page has been read.
      return url.href
    } catch {
      return anchor.href
    }
  }
  const seen = new Set()
  const results = []
  for (const anchor of document.querySelectorAll('a')) {
    const heading = anchor.querySelector('h3')
    if (!heading) continue
    const title = clean(heading.innerText)
    if (!title) continue
    const href = direct(anchor)
    if (!/^https?:/i.test(href) || seen.has(href)) continue
    const host = new URL(href).hostname
    if (/(^|\.)google\./i.test(host) && !/^\/(goto|url)\/?$/.test(new URL(href).pathname)) continue
    const box =
      anchor.closest('div.MjjYud, div.g, div[data-hveid], div.tF2Cxc, div.kb0PBd') ||
      heading.closest('div.MjjYud, div.g, div[data-hveid], div.tF2Cxc, div.kb0PBd') ||
      anchor.parentElement
    let snippet = ''
    for (const selector of ['.VwiC3b', '.IsZvec', '.aCOpRe', '[data-sncf]']) {
      const element = box?.querySelector(selector)
      if (element && clean(element.innerText)) {
        snippet = clean(element.innerText)
        break
      }
    }
    if (!snippet && box) {
      snippet = clean(box.innerText)
      if (snippet.startsWith(title)) snippet = snippet.slice(title.length).trim()
    }
    seen.add(href)
    results.push({ title: title.slice(0, 300), url: href, snippet: snippet.slice(0, 500) })
    if (results.length >= max) break
  }
  return results
}

async function webSearchTool(input) {
  const query = typeof input?.query === 'string' ? input.query.trim() : ''
  if (!query) throw new Error('A search query is required.')
  const max = Math.min(10, Math.max(1, Number(input?.max) || Number(input?.max_results) || 6))
  const window = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 1280,
    height: 1200,
    webPreferences: {
      partition: 'sircode-web-search',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  // Nobody sees this window, so nobody can be asked.
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  window.webContents.session.setPermissionCheckHandler(() => false)
  try {
    window.webContents.setUserAgent(SEARCH_UA)
    await window.webContents.session.cookies
      .set({ url: 'https://www.google.com', name: 'CONSENT', value: 'YES+', domain: '.google.com', path: '/', secure: true })
      .catch(() => {})
    const address = `https://www.google.com/search?q=${encodeURIComponent(query)}&num=${Math.min(10, max + 2)}&hl=en&gl=us&pws=0`
    let timer
    await Promise.race([
      window.loadURL(address, { userAgent: SEARCH_UA }).catch(() => {}),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Google took too long to answer.')), 25_000)
      }),
    ]).finally(() => clearTimeout(timer))
    // A consent screen can stand between the query and its results.
    const accepted = await window.webContents
      .executeJavaScript(
        `(() => { const button = [...document.querySelectorAll('button, a')].find((element) => /^(accept all|i agree|zaakceptuj wszystko|akceptuję)/i.test((element.innerText || '').trim())); if (button) { button.click(); return true } return false })()`,
        true,
      )
      .catch(() => false)
    if (accepted) await new Promise((resolve) => setTimeout(resolve, 2500))
    let results = []
    for (let attempt = 0; attempt < 10 && !results.length; attempt++) {
      results = await window.webContents.executeJavaScript(`(${extractSearchResults.toString()})(${max})`).catch(() => [])
      if (!results.length) await new Promise((resolve) => setTimeout(resolve, 400))
    }
    // /goto links are opaque wrappers tied to this search session. Open each
    // one in the hidden window and read where it finally landed. The result
    // cards are already captured, so navigating away costs nothing, and the
    // agent only ever sees real destination URLs.
    for (const result of results) {
      let url
      try {
        url = new URL(result.url)
      } catch {
        continue
      }
      if (!/(^|\.)google\./i.test(url.hostname) || !/^\/(goto|url)\/?$/.test(url.pathname)) continue
      const loaded = waitLoad(window.webContents, 12_000)
      await window.loadURL(result.url, { userAgent: SEARCH_UA }).catch(() => {})
      await loaded
      try {
        const final = new URL(window.webContents.getURL())
        if (/^https?:/i.test(final.href) && !/(^|\.)google\./i.test(final.hostname)) result.url = final.href
      } catch {
        // Keep the Google link when the landing page cannot be read.
      }
    }
    if (!results.length) {
      const page = await window.webContents
        .executeJavaScript(`({ title: document.title, text: (document.body?.innerText || '').slice(0, 500) })`)
        .catch(() => ({ title: '', text: '' }))
      const blocked = /captcha|unusual traffic|consent|before you continue/i.test(`${page.title} ${page.text}`)
      console.log(`[search] no results: ${page.title} — ${page.text.replace(/\s+/g, ' ').slice(0, 220)}`)
      return {
        name: 'built-in search',
        results: [],
        note: `No web results for "${query}".${blocked ? ' Google showed a consent or verification page.' : ''}${page.title ? ` (${page.title})` : ''} Try a differently worded query, or open a known page with fetch_url.`,
      }
    }
    return { name: 'built-in search', results }
  } finally {
    if (!window.isDestroyed()) window.destroy()
  }
}

/** Whether a Sir Code answers there, also one too old to prove itself (ourServer.mjs). */
async function reachable(url, timeout = 800) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) })
    return response.ok && (await response.json()).ok === true
  } catch {
    return false
  }
}

/** Starts the tools' file service, or adopts one already listening. */
async function startService() {
  if (service) {
    const previous = service
    service = null
    await previous.close().catch(() => {})
  }
  try {
    service = await claimAgentService({
      root: workspace,
      key: await ensureLocalKey(),
      log: (line) => console.log(`[files] ${line}`),
      host,
      // Whose scheduled tasks this service wakes.
      appUrl: APP_URL,
      // Keep preview links in saved messages working after a restart.
      previewTokenFile: path.join(app.getPath('userData'), 'preview-token'),
      dataFolder: app.getPath('userData'),
      stateFolder,
    })
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      console.warn(`[files] port ${FILES_PORT} is already in use; using the service that is there.`)
      // That service cannot reach this window, so say what will not work.
      void dialog.showMessageBox({
        type: 'warning',
        title: 'Sir Code',
        message: 'Notifications and other desktop tools are off',
        detail: `Another Sir Code server from before this start is holding port ${FILES_PORT}. Close Sir Code and the "bun run dev" window, then start Sir Code again.`,
      })
      return
    }
    throw error
  }
}

/** Offers the chats of a copy that ran from its source folder, once: at the first start. */
async function offerOldChats() {
  const electronData = path.join(app.getPath('appData'), 'Electron')
  // The Start Menu entry of that copy leads to its folder; the installer kept it aside.
  let linked = null
  try {
    linked = shell.readShortcutLink(path.join(installData, 'source.lnk')).cwd
  } catch {
    /* none, or not on Windows */
  }
  const folder = findSourceFolder({ userDatas: [userData, electronData], others: [linked] })
  if (!folder) return
  const chats = countChats(sourceState(folder))
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'Sir Code',
    message: `Bring in your ${chats === 1 ? 'chat' : `${chats} chats`}?`,
    detail: `Sir Code used to run from ${folder}. Its chats, projects, memory and connections are copied; the originals stay there.`,
    buttons: ['Bring them in', 'Start empty'],
    defaultId: 0,
    cancelId: 1,
  })
  if (response === 0) await takeChats(folder, electronData)
}

async function takeChats(folder, electronData = path.join(app.getPath('appData'), 'Electron')) {
  // A database is copied whole only while nobody writes to it.
  while (await reachable('http://localhost:5173/api/health')) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'Sir Code',
      message: 'Close the old Sir Code first',
      detail: 'It still runs from its folder. Close its window and the "bun run dev" window, then try again.',
      buttons: ['Try again', 'Cancel'],
      cancelId: 1,
    })
    if (response !== 0) return false
  }
  try {
    await bringChats({ from: sourceState(folder), to: stateFolder })
    await bringSettings({ from: electronData, to: userData })
    return true
  } catch (error) {
    dialog.showErrorBox('Sir Code', error instanceof Error ? error.message : String(error))
    return false
  }
}

/** File → Bring in chats…: for a folder the first start did not find. */
async function chooseOldChats(window) {
  const picked = await dialog.showOpenDialog(window, { title: 'Choose the folder Sir Code used to run from', properties: ['openDirectory'] })
  const folder = picked.filePaths[0]
  if (picked.canceled || !folder) return
  const chats = countChats(sourceState(folder))
  if (!chats) return void dialog.showMessageBox(window, { type: 'info', title: 'Sir Code', message: 'There are no Sir Code chats in this folder.' })
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'Sir Code',
    message: `Replace the chats in this app with ${chats} from that folder?`,
    detail: `Sir Code restarts. The chats that are here now are kept as a copy in ${userData}.`,
    buttons: ['Replace and restart', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  })
  if (response !== 0) return
  await stopServer()
  await takeChats(folder)
  sureToQuit = true
  startAgain(app)
  app.quit()
}

async function stopServer() {
  const running = server
  server = null
  // A round must not meet half a server, but a slow cloud must not hold the quitting either.
  await Promise.race([sync?.then((made) => made.close()).catch(() => {}), new Promise((done) => setTimeout(done, 3_000))])
  await running?.close().catch(() => {})
}

const installedPackage = () => existsSync(path.join(process.resourcesPath, 'package-type'))
const uninstallKind = () => installKind({ packed: PACKED, hasPackage: installedPackage() })
ipcMain.handle('sircode:uninstall-kind', (event) => (fromApp(event) ? uninstallKind() : null))
/** Starts the run that removes what the person ticked and the program, and quits. */
ipcMain.handle('sircode:uninstall', (event, kinds) => {
  if (!fromApp(event) || !uninstallKind() || !Array.isArray(kinds)) return false
  sureToQuit = true
  updates?.skip()
  if (canStartAtLogin) app.setLoginItemSettings({ ...LOGIN, openAtLogin: false })
  startAgain(app, [`--remove-data=${KINDS.filter((kind) => kinds.includes(kind)).join()}`, REMOVE_APP])
  app.quit()
  return true
})

/** Opened from the .dmg or from Downloads the app cannot update itself, so it offers to move. True when it goes. */
async function moveToApplications() {
  if (!PACKED || process.platform !== 'darwin' || !isLoose(bundleOf(process.execPath) ?? '')) return false
  const { response } = await dialog.showMessageBox({ type: 'question', message: 'Move Sir Code to the Applications folder?', detail: 'It can only update itself from there.', buttons: ['Move', 'Not now'], defaultId: 0, cancelId: 1 })
  try {
    return response === 0 && app.moveToApplicationsFolder()
  } catch {
    dialog.showErrorBox('Sir Code could not be moved', 'Drag it to the Applications folder yourself.')
    return false
  }
}

let updates = null
async function openUpdates() {
  let updater = null
  let why = 'source'
  const feedFile = path.join(process.resourcesPath, 'app-update.yml')
  // A .deb is installed by the system, which asks for the password.
  const asks = process.platform === 'linux' && !process.env.APPIMAGE
  // Only an installed copy can replace itself; the installer leaves this file.
  if (PACKED && existsSync(feedFile)) {
    const { platform } = process
    if (platform === 'darwin') {
      const bundle = bundleOf(process.execPath)
      if (canReplace(bundle)) updater = createMacUpdater({ app, bundle, feedFile, cache: path.join(app.getPath('home'), 'Library', 'Caches', 'sir-code-updater') })
    } else {
      const kinds = (await import('electron-updater')).default
      if (platform === 'win32') updater = kinds.autoUpdater
      // Chosen here: both Linux packages hold the same files.
      else if (process.env.APPIMAGE) updater = canWrite(path.dirname(process.env.APPIMAGE)) ? new kinds.AppImageUpdater() : null
      else if (installedPackage()) {
        updater = new kinds.DebUpdater()
        updater.app.relaunch = () => startAgain(app)
      }
      if (updater) updater.logger = null
    }
    why = updater ? null : 'place'
  }
  updates = createUpdates({
    version: VERSION,
    updater,
    why,
    onQuit: !asks,
    file: path.join(installData, 'updates.json'),
    tell: (state) => {
      sendToWindow('sircode:updates', state)
      drawTray()
    },
    beforeInstall: () => {
      sureToQuit = true
      // It may still be refused there, and the files can be replaced while the app runs.
      if (asks) return
      // The new one starts before this one is gone, and must not find it.
      if (process.platform === 'linux') app.releaseSingleInstanceLock()
      return stopServer()
    },
    notInstalled: () => {
      if (asks) return (sureToQuit = false)
      // The page server has stopped already.
      startAgain(app)
      app.quit()
    },
  })
  updates.start()
}
const updateCall = (channel, run) => ipcMain.handle(channel, (event, value) => (fromApp(event) && updates ? run(value) : null))
updateCall('sircode:updates-state', () => updates.state())
updateCall('sircode:updates-check', () => updates.check())
updateCall('sircode:updates-download', () => updates.download())
updateCall('sircode:updates-auto', (on) => updates.setAuto(on === true))
updateCall('sircode:updates-install', () => updates.install())

/** Whether our own server runs already. Fails when another program has the port, before anything sends the local key there. */
async function serverRuns() {
  // A server that has just been started may still be building.
  const found = await whoHas(APP_PORT, await ensureLocalKey(), { timeout: 15_000 })
  if (found === 'other' || (PACKED && found === 'ours')) throw portTaken(APP_PORT)
  return found === 'ours'
}

/** Vite plus the Worker, unless our own already `runs`. */
async function startApp(runs) {
  if (PACKED) {
    server = await startServer({ dist: path.join(projectRoot, 'dist'), stateFolder, port: APP_PORT, key: await ensureLocalKey(), envFolder: userData, log: (line) => console.log(line) })
    // It may listen in one of the places of `localhost` while another program has the other.
    if ((await whoHas(APP_PORT, await ensureLocalKey())) !== 'ours') throw portTaken(APP_PORT)
    return
  }
  if (runs) {
    console.log(`[app] using the server already running at ${APP_URL}`)
    return
  }
  console.log('[app] starting the app server…')
  // Before the start: what goes wrong with it is told at once, to whoever listens by then.
  const key = await ensureLocalKey()
  const child = spawn('bun', ['run', 'dev', '--strictPort'], {
    cwd: projectRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
    // Its own group, so ending it also ends the server that bun starts.
    detached: process.platform !== 'win32',
    // The dev config must not start a second file service under this app.
    env: { ...process.env, SIRCODE_DESKTOP: '1' },
  })
  // Known at once, so quitting while it starts ends it too.
  dev = child
  child.stdout.on('data', (chunk) => process.stdout.write(chunk))
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))
  child.on('exit', (code) => console.log(`[app] server exited (${code})`))
  try {
    await serverStarted(child, APP_PORT, key)
  } catch (error) {
    stopApp()
    throw error
  }
}

function stopApp() {
  if (!dev) return
  const child = dev
  dev = null
  killTree(child)
}

function createWindow({ hidden = false } = {}) {
  const window = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 720,
    minHeight: 520,
    show: !hidden,
    title: 'Sir Code',
    icon: process.platform === 'win32' ? APP_ICON.replace(/png$/, 'ico') : APP_ICON,
    ...barOptions(process.platform, nativeTheme.shouldUseDarkColors),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      preload: path.join(here, 'preload.cjs'),
    },
  })
  mainWindow = window
  windowClosed = hidden
  followWindow(window)
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    if (background.read().keep) hideWindow(window)
    else app.quit()
  })
  window.on('show', () => {
    windowClosed = false
  })
  for (const event of ['show', 'hide', 'minimize', 'restore']) window.on(event, () => voicePanel.settle())
  // A conversation ends with the page it runs in.
  for (const event of ['did-navigate', 'render-process-gone']) window.webContents.on(event, () => voicePanel.say(null))
  // Windows signs the person out: nothing can be asked now.
  window.on('session-end', () => {
    sureToQuit = true
  })
  // Dictation and voice mode use the microphone: only this app's own pages get
  // it here, and only they get what a page would otherwise ask the person for.
  const isOwn = (from) => URL.canParse(from) && APP_ORIGINS.includes(new URL(from).origin)
  window.webContents.session.setPermissionCheckHandler((_contents, permission, origin, details) => windowMay(permission, isOwn(origin), [details.mediaType]))
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const from = details.securityOrigin || details.requestingUrl || contents?.getURL() || ''
    if (!windowMay(permission, isOwn(from), details.mediaTypes)) return callback(false)
    if (permission !== 'media' || process.platform !== 'darwin') return callback(true)
    systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false))
  })
  // From its start, so what a page logs while it loads is there too.
  window.webContents.on('will-attach-webview', (_event, preferences) => {
    preferences.preload = fileURLToPath(PAGE_SCRIPT)
    // Its frames too, or a page's own frame would be refused without a card. They stay sandboxed, without Node.
    preferences.nodeIntegrationInSubFrames = true
  })
  window.webContents.on('did-attach-webview', (_event, contents) => watchWeb(contents))
  window.on('focus', () => window.flashFrame(false))
  window.on('focus', () => syncSeen(true))
  // The page itself does not always notice: it counts as visible while its browser pages are drawn.
  for (const event of ['minimize', 'hide']) window.on(event, () => (sendToWindow('sircode:window-away', {}), syncSeen(false)))
  window.loadURL(APP_URL)
  // Links go to the user's browser, not into the app's window. A preview in it
  // can ask for one too, so it takes a click.
  const clicked = watchGestures(window.webContents)
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (clicked()) openOutside(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (isOwn(url)) return
    event.preventDefault()
    if (clicked()) openOutside(url)
  })
  return window
}

serveWindowBar({ ipcMain, BrowserWindow, Menu, webContents })

function menu(window) {
  return Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        {
          label: 'Choose workspace folder…',
          async click() {
            const picked = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], defaultPath: workspace })
            if (picked.canceled || !picked.filePaths[0]) return
            workspace = picked.filePaths[0]
            await startService()
            window.setTitle(`Sir Code — ${path.basename(workspace)}`)
            Menu.setApplicationMenu(menu(window))
            window.reload()
          },
        },
        { label: `Now: ${path.basename(workspace)}`, enabled: false, click() {} },
        ...(PACKED ? [{ label: 'Bring in chats from an old Sir Code folder…', click: () => void chooseOldChats(window) }] : []),
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ])
}

// Files the composer asks for: the system picker, then either their text for
// the message or a copy inside the workspace.
ipcMain.handle('sircode:attach', async (event, kind, chat) => {
  const parent = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
  const picked = await dialog.showOpenDialog(parent, {
    title: kind === 'folder' ? 'Add a folder to the workspace' : 'Add files',
    properties: kind === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
  })
  if (picked.canceled || !picked.filePaths.length) return []
  return await attachPaths({ root: workspace, paths: picked.filePaths, chat })
})

ipcMain.handle('sircode:copy', async (_event, paths, chat) => copyIntoWorkspace({ root: workspace, paths: Array.isArray(paths) ? paths : [], chat }))

ipcMain.handle('sircode:workspace', () => workspace)

// Project folders: chosen by the user, then opened to the tools for this run.
ipcMain.handle('sircode:pick-folder', async (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
  const picked = await dialog.showOpenDialog(parent, { title: "Choose the project's folder", properties: ['openDirectory', 'createDirectory'] })
  if (picked.canceled || !picked.filePaths[0]) return null
  service?.allowWorkspace?.(picked.filePaths[0])
  return picked.filePaths[0]
})

ipcMain.handle('sircode:allow-workspace', (_event, folder) => {
  service?.allowWorkspace?.(folder)
  return true
})

// The app's own terminal panel: the same shell sessions the agent's tools use.
// Its output is pushed to the window as it arrives.
onTerminalOutput((id, text, ended) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('sircode:terminal-data', { id, text, ended })
})

ipcMain.handle('sircode:terminal-open', (_event, shell, cwd) => openUserTerminal({ cwd: typeof cwd === 'string' && path.isAbsolute(cwd) && existsSync(cwd) ? cwd : workspace, shell }))
ipcMain.handle('sircode:terminal-write', (_event, id, input) => writeUserTerminal(id, input))
ipcMain.handle('sircode:terminal-snapshot', (_event, id) => terminalSnapshot(id))
ipcMain.handle('sircode:terminal-shell', (_event, id, shell) => switchUserTerminalShell(id, shell))
// The play button of a file in a chat. Only a click of the person gets here.
ipcMain.handle('sircode:terminal-run', (_event, cwd, command, file) => startUserRun({ cwd, command, file }))
ipcMain.handle('sircode:terminal-runs', () => userRuns())
ipcMain.handle('sircode:terminal-stop', (_event, id) => stopUserRun(id))
ipcMain.handle('sircode:terminal-close', (_event, id) => closeUserTerminal(id))

// The Files app in the right sidebar: listings, text, and streamable preview URLs.
// The person may open every file and folder of the computer here; what the agent
// may read is decided in agent-service.mjs and stays as it is.
ipcMain.handle('sircode:files-list', (_event, folder) => listView(String(folder)))
ipcMain.handle('sircode:files-read', (_event, file) => readView(String(file)))
ipcMain.handle('sircode:files-save', (_event, file, change) => saveView(String(file), change ?? {}))
ipcMain.handle('sircode:files-office', (_event, file) => officeView(String(file)))
ipcMain.handle('sircode:files-preview', (_event, file) => service?.personUrl?.(file))

let finder = null
/** The workspace can change while the app runs. */
const pathFinder = () => (finder?.root === workspace ? finder.find : (finder = { root: workspace, find: createPathFinder({ root: workspace, home: app.getPath('home') }) }).find)
const opener = createOpener({
  shell,
  dialog,
  clipboard,
  window: () => mainWindow,
  panel: (file, folder, line) => sendToWindow('sircode:preview', { path: file, folder, ...(line ? { line } : {}) }),
  failed: (message) => sendToWindow('sircode:files-problem', { message }),
})
/** The chat a path stands in, '' when the page names none. */
const idOf = (chat) => (typeof chat === 'string' ? chat : '')
const NOT_THERE = 'There is no such file or folder.'
/** When only a name was written and several files have it, the person picks one. */
const pickMatch = (matches, items) =>
  Menu.buildFromTemplate(matches.map((match) => ({ label: match.path.replace(/&/g, '&&'), ...items(match) }))).popup({ window: mainWindow ?? undefined })

ipcMain.handle('sircode:files-find', (_event, text, base, chat) => pathFinder().find(text, base, idOf(chat)))
/** The file a reply shows with @path, or the one a tool worked on (`exact`). Asked for each one that is drawn, so never for a file on another computer. */
ipcMain.handle('sircode:files-embed', async (_event, text, base, chat, exact) => {
  if (isNetwork(String(text))) return null
  const { matches } = await pathFinder().resolve(text, base, idOf(chat), exact === true)
  const [match] = matches
  if (matches.length !== 1 || match.dir) return null
  const info = await stat(match.path)
  const kind = fileKind(match.path)
  let url = null
  if (['image', 'video', 'audio'].includes(kind)) url = await service?.personUrl?.(match.path)
  else if (kind === 'page') {
    // A page runs scripts, so one from outside the folders of the app waits for a click.
    try {
      url = service?.previewUrl?.(match.path) ?? null
    } catch {
      /* outside */
    }
  }
  let plan = null
  try {
    plan = (await service?.serverPlan?.(match.path)) ?? null
  } catch {
    /* outside: it runs by itself or not at all */
  }
  return { path: match.path, size: info.size, kind, url: url && `${url}?v=${Math.round(info.mtimeMs)}`, plan }
})
ipcMain.handle('sircode:files-open', async (_event, text, base, chat) => {
  const { matches, line } = await pathFinder().resolve(text, base, idOf(chat))
  if (!matches.length) return { ok: false, error: NOT_THERE }
  if (matches.length > 1) pickMatch(matches, (match) => ({ click: () => opener.act.panel(match.path, match.dir, line) }))
  else opener.act.panel(matches[0].path, matches[0].dir, line)
  return { ok: true }
})
ipcMain.handle('sircode:files-menu', async (_event, text, base, chat) => {
  const [{ matches, line }, apps] = await Promise.all([pathFinder().resolve(text, base, idOf(chat)), opener.apps()])
  if (!matches.length) return { ok: false, error: NOT_THERE }
  const menuOf = (match) => fileMenu({ ...match, line, apps }, opener.act)
  if (matches.length > 1) pickMatch(matches, (match) => ({ submenu: menuOf(match) }))
  else Menu.buildFromTemplate(menuOf(matches[0])).popup({ window: mainWindow ?? undefined })
  return { ok: true }
})

  // The Artifacts panel: list, create, import, open, export and remove.
  const artifactsWithUrls = async () => {
    const items = (await service?.artifacts?.()) ?? []
    return items.map((item) => ({ ...item, url: service?.previewUrl?.(item.entry) ?? null }))
  }
  const artifactById = async (id) => (await artifactsWithUrls()).find((item) => item.id === id) ?? null
  ipcMain.handle('sircode:artifacts-list', () => artifactsWithUrls())
  ipcMain.handle('sircode:artifact-create', (_event, input) => service?.createArtifact?.(input))
  ipcMain.handle('sircode:artifact-import', async (event, mode) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
    const picked = await dialog.showOpenDialog(win, {
      title: mode === 'folder' ? 'Add a folder to Artifacts' : 'Add files to Artifacts',
      // Windows and Linux cannot show files and folders in one dialog.
      properties: mode === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
    })
    if (picked.canceled) return []
    const made = []
    for (const source of picked.filePaths) {
      try {
        made.push(await service?.importArtifact?.(source))
      } catch {
        /* one unreadable choice should not stop the rest */
      }
    }
    return made.filter(Boolean)
  })
  ipcMain.handle('sircode:artifact-open', async (_event, id) => {
    const item = await artifactById(id)
    if (!item) return false
    return sendToWindow('sircode:preview', { path: item.entry })
  })
  ipcMain.handle('sircode:artifact-reveal', async (_event, id) => {
    const item = await artifactById(id)
    if (!item) return false
    shell.showItemInFolder(item.entry)
    return true
  })
  ipcMain.handle('sircode:artifact-remove', async (_event, id) => {
    await service?.removeArtifact?.(id)
    return true
  })
  // A linked server entry can be started from the play button beside it.
  // Asked for each link that is drawn, so not for a file on another computer.
  const planOf = async (file, base, chat) => {
    const { matches } = isNetwork(String(file)) ? { matches: [] } : await pathFinder().resolve(file, base, idOf(chat))
    return matches.length === 1 ? ((await service?.serverPlan?.(matches[0].path)) ?? null) : null
  }
  ipcMain.handle('sircode:files-server', async (_event, file, base, chat) => {
    try {
      return await planOf(file, base, chat)
    } catch {
      return null
    }
  })
  const serverUrl = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/[^\s"'<>]*)?/i
  const startDevServer = async (plan, chat) => {
    const show = (url) => void openWeb(url, chat ?? undefined).catch((error) => console.warn(`[browser] ${error?.message ?? error}`))
    const key = `${plan.cwd}\n${plan.command}`
    const existing = runningServers.get(key)
    if (existing) {
      if (existing.url) show(existing.url)
      return { ok: true, url: existing.url ?? null, command: plan.command, message: existing.url ? undefined : 'The server is already starting.' }
    }
    let child
    try {
      child = spawn(plan.command, {
        cwd: plan.cwd,
        shell: true,
        windowsHide: true,
        env: { ...process.env, BROWSER: 'none' },
      })
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not start the server.' }
    }
    const entry = { child, url: null, output: '', command: plan.command }
    runningServers.set(key, entry)
    let finish = () => {}
    const opened = new Promise((resolve) => {
      let settled = false
      finish = (result) => {
        if (settled) return
        settled = true
        resolve(result)
      }
      const collect = (chunk) => {
        entry.output = (entry.output + chunk.toString()).slice(-8000)
        if (entry.url) return
        const found = serverUrl.exec(entry.output)?.[0]
        if (!found) return
        entry.url = found.replace('0.0.0.0', 'localhost')
        show(entry.url)
        finish({ ok: true, url: entry.url, command: plan.command })
      }
      child.stdout?.on('data', collect)
      child.stderr?.on('data', collect)
      child.on('error', (error) => finish({ ok: false, error: error.message }))
      child.on('exit', (code) => {
        if (runningServers.get(key) === entry) runningServers.delete(key)
        if (!entry.url) finish({ ok: false, error: `The server stopped (exit ${code ?? 'unknown'}).${entry.output.trim() ? `\n${entry.output.trim().slice(-1500)}` : ''}` })
      })
      setTimeout(() => finish({ ok: true, url: entry.url, command: plan.command, message: entry.url ? undefined : 'The server started, but no web address appeared yet.' }), 15_000)
    })
    return opened
  }
  ipcMain.handle('sircode:files-start-server', async (_event, file, chat, base) => {
    try {
      const plan = await planOf(file, base)
      if (!plan) return { ok: false, error: 'This file does not start a web server.' }
      return await startDevServer(plan, chat)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not start the server.' }
    }
  })
  ipcMain.handle('sircode:artifact-export-pdf', async (_event, id) => {
    const item = await artifactById(id)
    if (!item) throw new Error('That artifact no longer exists.')
    if (!item.url) throw new Error('There is nothing to print for this artifact.')
    const viewer = new BrowserWindow({
      show: false,
      width: 1240,
      height: 900,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    try {
      await viewer.loadURL(item.url)
      // Let the page's own scripts lay out (slide decks size themselves here).
      await new Promise((resolve) => setTimeout(resolve, 350))
      const pdf = await viewer.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { marginType: 'custom', top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
      })
      // Keep the PDF beside the artifact folders, so it shows in the panel too.
      const folder = path.join(workspace, '.sircode', 'artifacts')
      await mkdir(folder, { recursive: true })
      const stem = item.title.replace(/[\\/:*?"<>|]/g, '-').trim() || path.basename(item.entry, path.extname(item.entry))
      let output = path.join(folder, `${stem}.pdf`)
      for (let n = 2; existsSync(output); n++) output = path.join(folder, `${stem}-${n}.pdf`)
      await writeFile(output, pdf)
      return { path: output, name: path.basename(output) }
    } finally {
      viewer.destroy()
    }
  })

// The Diff app: read-only git status, history and patches.
ipcMain.handle('sircode:git-status', (_event, folder) => service?.gitStatus?.(folder))
ipcMain.handle('sircode:git-log', (_event, folder, limit) => service?.gitLog?.(folder, limit))
ipcMain.handle('sircode:git-diff', (_event, folder, options) => service?.gitDiff?.(folder, options))

// Paid search APIs. The renderer may read the list without keys and replace
// it; a test uses the saved key without ever sending it back to the page.
ipcMain.handle('sircode:search-apis', () => getSearchApis().list())
ipcMain.handle('sircode:search-apis-save', (_event, entries) => getSearchApis().save(entries))
ipcMain.handle('sircode:search-apis-test', (_event, id) => getSearchApis().test(id))

// Which notifications the person wants, and a way to see that they arrive.
ipcMain.handle('sircode:notifications', () => notifier.settings())
ipcMain.handle('sircode:notifications-save', (_event, changes) => notifier.saveSettings(changes))
ipcMain.handle('sircode:notifications-test', () => notifier.test())

// The phone connection. Loaded apart from the rest and after the window, so
// nothing in it can keep the app from starting.
async function openPhone() {
  const [{ createGateway }, { createStore }, { localRequest }, { createRelayServer }] = await Promise.all([
    import('./remote/gateway.mjs'),
    import('./remote/devices.mjs'),
    import('./remote/request.mjs'),
    import('../relay/node.mjs'),
  ])
  const gateway = createGateway({
    store: createStore({
      folder: path.join(app.getPath('userData'), 'phone'),
      seal: systemSeal.seal,
      open: systemSeal.open,
    }),
    request: localRequest({ origin: APP_URL, key: await ensureLocalKey() }),
    // Every network this computer is on; the way in is still the pairing.
    openRelay: (own) => createRelayServer({ port: 4320, host: '0.0.0.0', ...own }),
    onChange: (status) => sendToWindow('sircode:phone-status', status),
  })
  await gateway.loaded
  return gateway
}
const PHONE_ACTIONS = ['status', 'enable', 'disable', 'setOptions', 'startPairing', 'confirm', 'remove']
ipcMain.handle('sircode:phone', async (_event, action, value) => {
  if (!PHONE_ACTIONS.includes(action)) throw new Error('Unknown action')
  phone ??= openPhone()
  return (await phone)[action](value)
})

// The same chats on other computers, and the account. Apart from the rest too.
async function openSync() {
  const [{ createSync }, { serviceAddress }, { localRequest }] = await Promise.all([import('./sync/sync.mjs'), import('./sync/service.mjs'), import('./remote/request.mjs')])
  const made = createSync({
    folder: path.join(app.getPath('userData'), 'sync'),
    seal: systemSeal,
    request: localRequest({ origin: APP_URL, key: await ensureLocalKey() }),
    base: serviceAddress(process.env.SIRCODE_SERVICE || OWN.service),
    device: os.hostname(),
    openExternal: (url) => shell.openExternal(url),
    onChange: (status) => sendToWindow('sircode:sync-status', status),
  })
  await made.loaded
  return made
}
const chatSync = () => (sync ??= openSync())
ipcMain.handle('sircode:sync', async (event, action, value) => {
  if (!fromApp(event)) throw new Error('Unknown action')
  return (await chatSync()).act(String(action), value)
})
const syncSeen = (front) => void sync?.then((made) => made.seen(front)).catch(() => {})

  // Sign in with ChatGPT: the browser does the OAuth, this process listens on
  // the loopback callback and hands the tokens to the page once.
  ipcMain.handle('sircode:chatgpt-connect', () =>
    connectChatGpt({ userData: app.getPath('userData'), keys: systemKeys, openExternal: (url) => shell.openExternal(url) }),
  )

// The Browser app's webview: the renderer announces it, so the agent's tools
// can drive the same page.
ipcMain.handle('sircode:web-register', (_event, id, chat, tab) => {
  const known = Number(id)
  const contents = webFor(known)
  const registered = Boolean(contents) && pages.register(chat ?? null, String(tab), known)
  if (registered) guardPages()
  return registered
})
ipcMain.handle('sircode:web-unregister', (_event, id) => {
  pages.unregister(Number(id))
  return true
})
ipcMain.handle('sircode:web-active', (_event, chat, tab) => pages.activate(String(chat), tab ? pages.contents(tab) : null))
ipcMain.handle('sircode:web-shown', (_event, tabs) => {
  pages.show(Array.isArray(tabs) ? tabs : [])
  closeUnneeded()
  guardPages()
  return true
})
ipcMain.handle('sircode:web-drop', (_event, chat) => {
  pages.drop(String(chat))
  return true
})
ipcMain.handle('sircode:web-settings', (_event, value) => {
  if (!value || typeof value !== 'object') return true
  for (const key of ['cursor', 'movement', 'humanizer', 'direction', 'shock', 'glow']) {
    if (typeof value[key] === 'boolean') browser.settings[key] = value[key]
  }
  browser.humanizer = browser.settings.humanizer
  return true
})
ipcMain.handle('sircode:web-clear-data', async (_event, id, mode) => {
  const contents = webFor(Number(id))
  if (!contents) return false
  const which = mode === 'cache' || mode === 'cookies' ? mode : 'all'
  if (which !== 'cache') await contents.session.clearStorageData().catch(() => {})
  if (which !== 'cookies') await contents.session.clearCache().catch(() => {})
  return true
})

// The agent's turn ended: remove the cursor it was working with, so the page
// goes back to being the person's.
ipcMain.handle('sircode:web-cursor-hide', async (_event, chat) => {
  pages.rest(chat)
  guardPages()
  const contents = pageOfChat(chat)
  if (!contents) return true
  await contents
    .executeJavaScript(`(() => { const layer = document.getElementById('__sircode_agent_cursor'); if (layer) { layer.style.display = 'none'; delete layer.dataset.x; delete layer.dataset.y; } })()`)
    .catch(() => {})
  return true
})

ipcMain.handle('sircode:web-cursor-done', (_event, id) => {
  const waiter = cursorWaiters.get(Number(id))
  if (waiter) {
    cursorWaiters.delete(Number(id))
    waiter(true)
  }
  return true
})

// ---------------------------------------------------------------------------
// Annotating what is on screen: an element picker inside a page, a freehand
// region, and a screenshot of the chosen area with a little room around it.

const previewFrame = (url) => {
  const wanted = String(url ?? '')
  if (!wanted || !mainWindow || mainWindow.isDestroyed()) return null
  const frames = mainWindow.webContents.mainFrame.framesInSubtree ?? []
  return (
    frames.find((frame) => !frame.isDestroyed?.() && (frame.url === wanted || frame.url.split('?')[0] === wanted.split('?')[0])) ??
    frames.find((frame) => !frame.isDestroyed?.() && (decodeURI(frame.url).includes(decodeURI(wanted)) || decodeURI(wanted).includes(decodeURI(frame.url)))) ??
    null
  )
}

const annotatePreviewFrame = async (url, mode) => {
  const frame = previewFrame(url)
  if (!frame) throw new Error('The preview is not ready yet.')
  const installed = await installAnnotation(frame)
  if (!installed) throw new Error('This preview cannot be annotated.')
  await frame.executeJavaScript(STOP_ANNOTATION, true).catch(() => {})
  await frame.executeJavaScript(START_ANNOTATION(mode), true)
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    if (frame.isDestroyed?.()) throw new Error('The preview closed while choosing.')
    const result = await frame.executeJavaScript(READ_ANNOTATION, true).catch(() => null)
    if (result) {
      await frame.executeJavaScript(STOP_ANNOTATION, true).catch(() => {})
      return result
    }
    await new Promise((resolve) => setTimeout(resolve, 180))
  }
  await frame.executeJavaScript(STOP_ANNOTATION, true).catch(() => {})
  throw new Error('No selection was made.')
}

ipcMain.handle('sircode:annotation-web-start', async (_event, id, mode) => {
  const contents = webFor(Number(id))
  if (!contents) return false
  const installed = await installAnnotation(contents)
  if (!installed) return false
  await contents.executeJavaScript(STOP_ANNOTATION, true).catch(() => {})
  await contents.executeJavaScript(START_ANNOTATION(mode), true)
  return true
})

ipcMain.handle('sircode:annotation-web-read', async (_event, id) => {
  const contents = webFor(Number(id))
  if (!contents) return null
  return await contents.executeJavaScript(READ_ANNOTATION, true).catch(() => null)
})

ipcMain.handle('sircode:annotation-web-stop', async (_event, id) => {
  const contents = webFor(Number(id))
  if (!contents) return false
  await contents.executeJavaScript(STOP_ANNOTATION, true).catch(() => {})
  return true
})

ipcMain.handle('sircode:annotation-frame', async (_event, url, mode) => annotatePreviewFrame(url, mode))

ipcMain.handle('sircode:capture-rect', async (event, rect) => {
  const window = BrowserWindow.fromWebContents(event.sender) ?? mainWindow
  if (!window || window.isDestroyed()) return null
  const [width, height] = window.getContentSize()
  const left = Math.max(0, Math.min(width - 1, Math.round(Number(rect?.x) || 0)))
  const top = Math.max(0, Math.min(height - 1, Math.round(Number(rect?.y) || 0)))
  const right = Math.max(left + 1, Math.min(width, Math.round(left + (Number(rect?.width) || 1))))
  const bottom = Math.max(top + 1, Math.min(height, Math.round(top + (Number(rect?.height) || 1))))
  const image = await window.capturePage({ x: left, y: top, width: right - left, height: bottom - top }).catch(() => null)
  if (!image || image.isEmpty()) return null
  return image.toDataURL()
})

// ---------------------------------------------------------------------------
// The global screenshot shortcut (shotShortcut.mjs) captures the application
// window that is in front, then puts it straight into the composer. It never
// captures the whole desktop.

const screenshotError = (message) => {
  console.warn(`[screenshot] ${message}`)
  void notifier.message('Sir Code screenshot', message)
}

let appShotBusy = false
async function screenshotActiveApp() {
  if (appShotBusy) return
  appShotBusy = true
  try {
    let image = null
    let appName = ''
    let title = ''
    let picked = false
    const wayland = isWayland()
    const active = wayland ? null : await activeWindowInfo()
    const sircodeActive = active
      ? active.pid === process.pid || windowKey(active.title) === windowKey(mainWindow?.getTitle())
      : Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused())
    if (sircodeActive) {
      image = await mainWindow.capturePage().catch(() => null)
      if (image && !image.isEmpty()) {
        appName = 'Sir Code'
        title = mainWindow.getTitle()
      } else {
        image = null
      }
    }
    if (!image && wayland) {
      const shot = await portalShot()
      // They closed the desktop's dialog.
      if (!shot) return
      image = nativeImage.createFromBuffer(shot.png)
      picked = shot.picked
      appName = picked ? 'Chosen by you' : 'Active window'
    }
    if (!image) {
      if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
        // The first look at the screen makes macOS ask and puts the app on its list.
        await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1, height: 1 } }).catch(() => [])
        throw new Error('macOS has to allow this first: turn on Sir Code in System Settings, Privacy & Security, Screen Recording, then start Sir Code again.')
      }
      // Sending another window than the one in front would show the model
      // something the person did not choose.
      const unknown = 'Which window was in front is not known, so no screenshot was taken.'
      if (!active?.id && !active?.title && !active?.process) throw new Error(unknown)
      const displays = screen.getAllDisplays()
      const width = Math.max(800, ...displays.map((display) => Math.round(display.size.width * display.scaleFactor)))
      const height = Math.max(600, ...displays.map((display) => Math.round(display.size.height * display.scaleFactor)))
      const captured = await captureFront({
        active,
        look: () =>
          desktopCapturer.getSources({
            types: ['window'],
            thumbnailSize: { width: Math.min(width, 7_680), height: Math.min(height, 4_320) },
            fetchWindowIcons: false,
          }),
      })
      const { source } = captured
      if (!source) throw new Error(unknown)
      image = captured.image
      // “electron” is a process name, not a useful application name; the
      // window source usually has the readable title in that case.
      appName = active?.process && !/^electron(\.exe)?$/i.test(active.process) ? active.process : source.name || active?.process || 'Application'
      title = active?.title || source.name
    }
    if (!image || image.isEmpty()) throw new Error('The application window could not be captured.')
    const { width, height } = image.getSize()
    if (!width || !height) throw new Error('The application window could not be captured.')
    const label = appName.replace(/\.exe$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 80) || 'Application'
    const target = `Screenshot — ${label}`
    const summary = title && windowKey(title) !== windowKey(label) ? title : picked ? 'Screenshot' : 'Application window'
    const context = (
      picked
        ? ['Screenshot the person chose in the dialog of their desktop.', `${width}×${height} px.`]
        : [
            'Screenshot of the application window that was in front when the screenshot shortcut was pressed.',
            ...(wayland && !title ? [] : [`Application: ${label}${title ? `\nWindow: ${title}` : ''}`]),
            `Captured window only (${width}×${height} px), not the full screen.`,
          ]
    ).join('\n')
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('The Sir Code window is not open.')
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    if (!sendToWindow('sircode:app-screenshot', { dataUrl: image.toDataURL(), target, summary, context })) {
      throw new Error('The screenshot could not be sent to the composer.')
    }
  } catch (error) {
    screenshotError(String(error?.message ?? error).slice(0, 300))
  } finally {
    appShotBusy = false
  }
}

const shotShortcut = createShotShortcut({
  file: path.join(userData, 'screenshot.json'),
  globalShortcut,
  take: () => void screenshotActiveApp(),
  pressed: () => sendToWindow('sircode:shot-pressed'),
})
const shotState = () => ({ ...shotShortcut.state(), wayland: isWayland() })
ipcMain.handle('sircode:shot', (event) => (fromApp(event) ? shotState() : null))
ipcMain.handle('sircode:shot-save', (event, shortcut) => {
  if (!fromApp(event)) return null
  shotShortcut.save(shortcut)
  return shotState()
})
ipcMain.on('sircode:shot-recording', (event, on) => {
  if (fromApp(event)) shotShortcut.recording(on === true)
})

// One instance: a second launch focuses the window rather than starting a
// second file service on the same port.
if (removal) {
  void removeData({ kinds: removal, userData, installData, home: app.getPath('home'), workspace: defaultWorkspace(), clearKeys: () => systemKeys.clearAll() }).then(async (failed) => {
    if (process.argv.includes(REMOVE_APP)) {
      await app.whenReady()
      const left = await removeProgram({ kind: uninstallKind(), home: app.getPath('home'), trash: (file) => shell.trashItem(file) })
      if (left) dialog.showErrorBox('Sir Code', left)
    }
    app.exit(failed.length ? 1 : 0)
  })
} else if (!app.requestSingleInstanceLock() || process.argv.includes(QUIT)) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (argv.includes(QUIT)) {
      sureToQuit = true
      // An installer asked for it; a waiting update must not start beside it.
      updates?.skip()
      app.quit()
    } else if (argv.includes(SHOT)) void screenshotActiveApp()
    else if (!argv.includes(HIDDEN)) showWindow()
  })

  app.whenReady().then(async () => {
    if (await moveToApplications()) return
    if (PACKED && process.platform !== 'win32') process.env.PATH = joinPaths(await shellPath(), process.env.PATH)
    if (process.env.APPIMAGE) addToMenu({ file: process.env.APPIMAGE, icon: APP_ICON, dataHome: dataHomeOf(app.getPath('home')), log: console.warn })
    workspace = workspace || defaultWorkspace()
    registerWithWindows({ app, shell, icon: PACKED ? process.execPath : APP_ICON.replace(/png$/, 'ico'), main: PACKED ? '' : path.join(here, 'main.mjs'), cwd: PACKED ? path.dirname(process.execPath) : projectRoot, log: (line) => console.warn(line) })
    keySession(session.defaultSession, await ensureLocalKey())
    if (!PACKED) app.dock?.setIcon(APP_ICON)
    if (!PACKED) noteSourceFolder(userData, projectRoot)
    else {
      if (countChats(stateFolder) === null && !existsSync(path.join(stateFolder, 'version.json'))) await offerOldChats()
      await backupBefore({ stateFolder, version: VERSION })
    }
    const runs = await serverRuns()
    await startService()
    await startApp(runs)
    const window = createWindow({ hidden: startsHidden() })
    openTray()
    powerMonitor.on('shutdown', () => {
      sureToQuit = true
      app.quit()
    })
    Menu.setApplicationMenu(menu(window))
    window.setTitle(`Sir Code — ${path.basename(workspace)}`)
    console.log(`[files] workspace: ${workspace}`)
    shotShortcut.start()
    void openUpdates()
    void moveFileKeys()
    phone ??= openPhone()
    phone.catch((error) => console.warn('[phone] could not start:', error instanceof Error ? error.message : error))
    chatSync().catch((error) => console.warn('[sync] could not start:', error instanceof Error ? error.message : error))

    app.on('activate', () => showWindow())
  }).catch((error) => {
    // Ending its server is what quitting does.
    if (quitting) return
    console.error(error)
    // Without a window the app would only vanish.
    dialog.showErrorBox('Sir Code could not start', `${error?.code === 'EADDRINUSE' || /address already in use/i.test(String(error?.message)) ? `Another program uses port ${APP_PORT}. Close it or restart the computer.` : (error?.message ?? error)}`)
    app.quit()
  })
}

app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('before-quit', (event) => {
  const working = work?.replies().length ?? 0
  if (working && !sureToQuit) {
    event.preventDefault()
    void askToQuit(working)
    return
  }
  quitting = sureToQuit = true
  work?.stop()
  voicePanel.close()
  // The database is closed before the program ends, or an installer finds it in use.
  if (server) {
    event.preventDefault()
    void stopServer().then(() => app.quit())
    return
  }
  updates?.stop()
  stopAllRuns()
  notifier.closeAll()
  tray?.destroy()
  void phone?.then((gateway) => gateway.close()).catch(() => {})
  stopApp()
  for (const { child } of runningServers.values()) {
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    else child.kill()
  }
  runningServers.clear()
  if (service) void service.close().catch(() => {})
})
