// Sir Code Browser Control — service worker.
//
// One WebSocket to Sir Code's loopback bridge. Sir Code sends a command, this worker
// runs it with the ordinary tabs/scripting APIs, and the result goes back on
// the same socket. Reconnects while the browser is open, so installing Sir Code
// after the browser (or restarting either one) heals itself.

const BRIDGE = 'ws://127.0.0.1:4319/browser-bridge'
const GROUP_TITLE = 'Sir Code'
const GROUP_COLOR = 'orange'
const RETRY_MIN = 1000
const RETRY_MAX = 15000
const RESTRICTED = /^(chrome|edge|about|devtools|view-source):|^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i

let socket = null
let retryTimer = null
let pingTimer = null
let attempts = 0
let lastError = ''
let queue = Promise.resolve()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Every tab Sir Code works with joins one "Sir Code" group, the way the Claude
// extension collects the tabs it is attached to.
async function groupTab(tabId) {
  if (!chrome.tabs?.group || !chrome.tabGroups?.update || !Number.isInteger(tabId)) return null
  try {
    const tab = await chrome.tabs.get(tabId)
    let groupId = tab.groupId
    if (!Number.isInteger(groupId) || groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
      groupId = await chrome.tabs.group({ tabIds: [tab.id] })
    }
    await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: GROUP_COLOR })
    return groupId
  } catch {
    // Pinned tabs and windows without tab groups refuse quietly.
    return null
  }
}

async function groupActiveTab() {
  let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!tabs.length) tabs = await chrome.tabs.query({ active: true })
  const tab = tabs[0]
  if (!tab) return null
  const groupId = await groupTab(tab.id)
  return { groupId, tab: tabInfo(tab) }
}

function browserName() {
  const ua = navigator.userAgent
  if (/\bEdg\//.test(ua)) return 'Microsoft Edge'
  if (/\bOPR\//.test(ua)) return 'Opera'
  if (/\bVivaldi\//.test(ua)) return 'Vivaldi'
  if (/\bFirefox\//.test(ua)) return 'Firefox'
  return 'Google Chrome'
}

function manifestVersion() {
  try {
    return chrome.runtime.getManifest().version
  } catch {
    return ''
  }
}

function connectionState() {
  return {
    connected: !!socket && socket.readyState === WebSocket.OPEN,
    browser: browserName(),
    version: manifestVersion(),
    lastError,
    bridge: BRIDGE,
  }
}

function scheduleReconnect() {
  if (retryTimer) return
  const delay = Math.min(RETRY_MAX, RETRY_MIN * 2 ** Math.min(attempts, 4))
  attempts++
  retryTimer = setTimeout(() => {
    retryTimer = null
    connect()
  }, delay)
}

function connect() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return
  clearTimeout(retryTimer)
  retryTimer = null
  let ws
  try {
    ws = new WebSocket(`${BRIDGE}?browser=${encodeURIComponent(browserName())}&version=${encodeURIComponent(manifestVersion())}`)
  } catch (error) {
    lastError = error?.message || String(error)
    scheduleReconnect()
    return
  }
  socket = ws
  ws.addEventListener('open', () => {
    if (socket !== ws) return
    attempts = 0
    lastError = ''
    ws.send(JSON.stringify({ type: 'hello', browser: browserName(), version: manifestVersion() }))
    clearInterval(pingTimer)
    pingTimer = setInterval(() => {
      if (socket === ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', at: Date.now() }))
    }, 20_000)
  })
  ws.addEventListener('message', (event) => {
    let message
    try {
      message = JSON.parse(String(event.data))
    } catch {
      return
    }
    if (message?.type !== 'command' || typeof message.id !== 'string') return
    queue = queue
      .then(() => runCommand(message))
      .catch(() => {
        /* runCommand reports its own errors */
      })
  })
  ws.addEventListener('close', () => {
    if (socket !== ws) return
    socket = null
    clearInterval(pingTimer)
    pingTimer = null
    scheduleReconnect()
  })
  ws.addEventListener('error', () => {
    lastError = 'Sir Code is not running, or its local service is not reachable on 127.0.0.1:4319.'
    try {
      ws.close()
    } catch {
      /* close follows */
    }
  })
}

function reply(id, ok, result, error) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return
  socket.send(JSON.stringify(ok ? { type: 'result', id, ok: true, result } : { type: 'result', id, ok: false, error: String(error || 'The command failed.') }))
}

async function runCommand(message) {
  try {
    const result = await handle(message.command, message.params || {})
    reply(message.id, true, result)
  } catch (error) {
    reply(message.id, false, undefined, error?.message || String(error))
  }
}

function normalizeUrl(raw) {
  const value = String(raw ?? '').trim()
  if (!value) throw new Error('A URL or address is required.')
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:\\/i.test(value)) return value
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(value)) return `http://${value}`
  return `https://${value}`
}

function tabInfo(tab) {
  if (!tab) return null
  return {
    id: tab.id,
    windowId: tab.windowId,
    active: !!tab.active,
    title: tab.title || '',
    url: tab.url || tab.pendingUrl || '',
    status: tab.status || '',
  }
}

async function activeTab() {
  let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!tabs.length) tabs = await chrome.tabs.query({ active: true })
  // A browser window that is not focused can report no active tab; fall back
  // to the first ordinary tab instead of failing every command.
  if (!tabs.length) tabs = await chrome.tabs.query({})
  if (!tabs.length) throw new Error('There is no open tab in this browser.')
  return tabs.find((tab) => tab.active) || tabs[0]
}

async function targetTab(tabId, { activate = false } = {}) {
  let tab
  if (Number.isInteger(tabId)) tab = await chrome.tabs.get(tabId)
  else tab = await activeTab()
  if (!tab) throw new Error('There is no tab to work with.')
  if (activate) {
    if (chrome.windows?.update) await chrome.windows.update(tab.windowId, { focused: true })
    await chrome.tabs.update(tab.id, { active: true })
    await sleep(180)
    tab = await chrome.tabs.get(tab.id)
  }
  return tab
}

async function waitForLoad(tabId, timeout = 15_000) {
  const start = Date.now()
  await sleep(250)
  let tab = await chrome.tabs.get(tabId)
  while (Date.now() - start < timeout) {
    if (tab.status === 'complete') return tab
    await sleep(150)
    tab = await chrome.tabs.get(tabId)
  }
  return tab
}

async function ensureContent(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const url = tab.url || tab.pendingUrl || ''
  if (RESTRICTED.test(url)) {
    throw new Error(`This page can't be controlled by an extension (${url || 'a browser page'}). Open an ordinary http(s) page first.`)
  }
  let lastError
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
      return tab
    } catch (error) {
      lastError = error
      await sleep(220)
    }
  }
  throw new Error(`Can't reach the page: ${lastError?.message || lastError || 'scripting was refused'}`)
}

async function pageCommand(tabId, command, params = {}) {
  await ensureContent(tabId)
  let response
  try {
    response = await chrome.tabs.sendMessage(tabId, { type: 'sircode-command', command, params })
  } catch (error) {
    // A page that was still loading can lose the new content script; inject once more.
    await sleep(250)
    await ensureContent(tabId)
    response = await chrome.tabs.sendMessage(tabId, { type: 'sircode-command', command, params })
  }
  if (response?.__error) throw new Error(response.__error)
  return response
}

async function tabsCommand(params) {
  const action = String(params.action || 'list').toLowerCase()
  if (action === 'list') {
    const limit = Math.max(1, Math.min(200, Number(params.limit) || 80))
    const query = String(params.query || '').trim().toLowerCase()
    const tabs = await chrome.tabs.query({})
    const filtered = tabs
      .filter((tab) => !query || `${tab.title || ''} ${tab.url || ''}`.toLowerCase().includes(query))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.windowId - b.windowId || (a.index ?? 0) - (b.index ?? 0))
      .slice(0, limit)
    return { tabs: filtered.map(tabInfo) }
  }
  if (action === 'open') {
    const url = normalizeUrl(params.url)
    const tab = await chrome.tabs.create({ url, active: params.active !== false })
    await groupTab(tab.id)
    const loaded = await waitForLoad(tab.id)
    return { action: 'Opened tab', tab: tabInfo(loaded) }
  }
  const tab = await targetTab(params.tab_id)
  if (action === 'activate') {
    if (chrome.windows?.update) await chrome.windows.update(tab.windowId, { focused: true })
    const active = await chrome.tabs.update(tab.id, { active: true })
    return { action: 'Activated tab', tab: tabInfo(active) }
  }
  if (action === 'close') {
    await chrome.tabs.remove(tab.id)
    return { action: 'Closed tab', tab: tabInfo(tab) }
  }
  if (action === 'reload') {
    await chrome.tabs.reload(tab.id)
    const loaded = await waitForLoad(tab.id)
    return { action: 'Reloaded tab', tab: tabInfo(loaded) }
  }
  if (action === 'back' || action === 'forward') {
    await (action === 'back' ? chrome.tabs.goBack(tab.id) : chrome.tabs.goForward(tab.id))
    const loaded = await waitForLoad(tab.id)
    return { action: action === 'back' ? 'Went back' : 'Went forward', tab: tabInfo(loaded) }
  }
  throw new Error(`Unknown tabs action "${action}". Use list, open, activate, close, reload, back or forward.`)
}

async function navigate(params) {
  const url = normalizeUrl(params.url)
  let tab
  if (params.new_tab === true) {
    tab = await chrome.tabs.create({ url, active: true })
    await groupTab(tab.id)
  } else {
    tab = await targetTab(params.tab_id)
    await chrome.tabs.update(tab.id, { url })
  }
  const loaded = await waitForLoad(tab.id, 20_000)
  return { loaded: loaded.status === 'complete', tab: tabInfo(loaded) }
}

async function waitCommand(params) {
  const tab = await targetTab(params.tab_id)
  const started = Date.now()
  const timeout = Math.max(300, Math.min(30_000, Number(params.timeout_ms) || 5000))
  const gone = params.gone === true
  const selector = params.selector ? String(params.selector) : ''
  const text = params.text ? String(params.text) : ''
  const url = params.url_includes ? String(params.url_includes) : ''
  let last = null
  while (Date.now() - started <= timeout) {
    {
      const info = await chrome.tabs.get(tab.id)
      const currentUrl = info.url || ''
      let ok = true
      if (url) ok = ok && currentUrl.toLowerCase().includes(url.toLowerCase())
      if ((selector || text) && info.status === 'complete') {
        try {
          const probe = await pageCommand(tab.id, 'probe', { selector, text })
          if (selector) ok = ok && probe.selector === true
          if (text) ok = ok && probe.text === true
          last = probe
        } catch (error) {
          last = { error: error.message }
          ok = false
        }
      }
      if (gone ? !ok : ok) {
        return { ms: Date.now() - started, tab: tabInfo(info), ...(last || {}) }
      }
    }
    await sleep(220)
  }
  throw new Error(
    `Timed out after ${timeout} ms waiting for ${[selector && `selector ${selector}`, text && `text "${text}"`, url && `URL containing ${url}`].filter(Boolean).join(', ') || 'the page'}.`,
  )
}

async function evalCommand(params) {
  const tab = await targetTab(params.tab_id)
  const source = String(params.code ?? '')
  if (!source.trim()) throw new Error('Some JavaScript to run is required.')
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    args: [source],
    func: async (code) => {
      try {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
        const fn = new AsyncFunction(code)
        const value = await fn()
        let safe
        try {
          safe = JSON.parse(JSON.stringify(value === undefined ? null : value))
        } catch {
          safe = String(value)
        }
        return { ok: true, value: safe }
      } catch (error) {
        return { ok: false, error: error?.message || String(error) }
      }
    },
  })
  const result = entry?.result
  if (!result?.ok) throw new Error(result?.error || 'The script failed.')
  return { value: result.value, tab: tabInfo(tab) }
}

async function screenshot(params) {
  if (typeof chrome.tabs.captureVisibleTab !== 'function') {
    throw new Error('This browser does not expose tab screenshots to extensions. Use browser_snapshot or browser_text instead.')
  }
  const tab = await targetTab(params.tab_id, { activate: true })
  await sleep(280)
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
  return { dataUrl, tab: tabInfo(await chrome.tabs.get(tab.id)) }
}

async function handle(command, params) {
  switch (command) {
    case 'status': {
      const tabs = await chrome.tabs.query({})
      return { browser: browserName(), version: manifestVersion(), tabs: tabs.length, active: tabInfo(await activeTab()) }
    }
    case 'tabs':
      return tabsCommand(params)
    case 'navigate':
      return navigate(params)
    case 'snapshot': {
      const tab = await targetTab(params.tab_id)
      const page = await pageCommand(tab.id, 'snapshot', { maxElements: params.max_elements })
      return { ...page, tab: tabInfo(tab) }
    }
    case 'text': {
      const tab = await targetTab(params.tab_id)
      const result = await pageCommand(tab.id, 'text', { selector: params.selector, maxChars: params.max_chars })
      return { ...result, tab: tabInfo(tab) }
    }
    case 'click': {
      const tab = await targetTab(params.tab_id)
      const result = await pageCommand(tab.id, 'click', {
        target: { ref: params.ref, selector: params.selector, text: params.text, x: params.x, y: params.y },
        double: params.double === true,
      })
      await sleep(320)
      const loaded = await waitForLoad(tab.id, 8000)
      return { ...result, scheduled: true, tab: tabInfo(loaded) }
    }
    case 'type': {
      const tab = await targetTab(params.tab_id)
      const result = await pageCommand(tab.id, 'type', {
        target: { ref: params.ref, selector: params.selector, text: params.text },
        text: params.text ?? '',
        submit: params.submit !== false,
        clear: params.clear !== false,
      })
      await sleep(340)
      const loaded = await waitForLoad(tab.id, params.submit === false ? 1500 : 10_000)
      return { ...result, tab: tabInfo(loaded) }
    }
    case 'press': {
      const tab = await targetTab(params.tab_id)
      const result = await pageCommand(tab.id, 'press', {
        target: params.ref || params.selector || params.text ? { ref: params.ref, selector: params.selector, text: params.text } : null,
        key: params.key,
        modifiers: params.modifiers,
      })
      await sleep(260)
      const loaded = await waitForLoad(tab.id, 5000)
      return { ...result, tab: tabInfo(loaded) }
    }
    case 'scroll': {
      const tab = await targetTab(params.tab_id)
      const result = await pageCommand(tab.id, 'scroll', {
        target: params.ref || params.selector || params.text ? { ref: params.ref, selector: params.selector, text: params.text } : null,
        direction: params.direction,
        amount: params.amount,
      })
      return { ...result, tab: tabInfo(tab) }
    }
    case 'wait':
      return waitCommand(params)
    case 'eval':
      return evalCommand(params)
    case 'screenshot':
      return screenshot(params)
    default:
      throw new Error(`Unknown command "${command}".`)
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'sircode-status') {
    sendResponse(connectionState())
    return false
  }
  if (message?.type === 'sircode-group-tab') {
    groupActiveTab()
      .then((result) => sendResponse(result || { error: 'There is no tab to group.' }))
      .catch((error) => sendResponse({ error: error?.message || String(error) }))
    return true
  }
  if (message?.type === 'sircode-reconnect') {
    try {
      socket?.close()
    } catch {
      /* already closed */
    }
    socket = null
    attempts = 0
    lastError = ''
    connect()
    sendResponse({ ok: true })
    return false
  }
  return false
})

// The toolbar button opens the chat panel instead of a popup.
function openPanelOnAction() {
  if (!chrome.sidePanel?.setPanelBehavior) return
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
    /* older browsers keep the plain action */
  })
}

openPanelOnAction()
chrome.alarms.create('sircode-reconnect', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'sircode-reconnect') connect()
})
chrome.runtime.onInstalled.addListener(() => {
  openPanelOnAction()
  connect()
})
chrome.runtime.onStartup.addListener(connect)
chrome.tabs.onActivated.addListener(() => connect())
chrome.tabs.onUpdated.addListener((_tabId, info) => {
  if (info.status === 'complete') connect()
})

connect()
