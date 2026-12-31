// The Sir Code side panel: the chat itself, loaded from the local app, plus the
// state of the connection between this browser and Sir Code's bridge.

// The installed app, or one that runs from its source folder.
const APP_URLS = ['http://localhost:41730', 'http://localhost:5173']
let appUrl = APP_URLS[0]
const frame = document.getElementById('app')
const offline = document.getElementById('offline')
const dot = document.getElementById('dot')
const state = document.getElementById('state')
const reload = document.getElementById('reload')
const openTab = document.getElementById('tab')
const groupButton = document.getElementById('group')
const retry = document.getElementById('retry')

let loaded = false
let busy = false

async function appReachable() {
  for (const url of loaded ? [appUrl] : APP_URLS) {
    try {
      const response = await fetch(`${url}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(2500) })
      if (!response.ok) continue
      appUrl = url
      return true
    } catch {
      /* not this one */
    }
  }
  return false
}

async function bridgeState() {
  try {
    return await chrome.runtime.sendMessage({ type: 'sircode-status' })
  } catch {
    return null
  }
}

/** Opens the chat once the app answers, and keeps it loaded from then on. */
function showApp() {
  if (loaded) return
  loaded = true
  frame.src = `${appUrl}/`
}

function paint({ up, bridge }) {
  offline.hidden = up
  dot.className = `dot ${!up ? 'off' : bridge?.connected ? 'on' : 'warn'}`
  state.textContent = !up ? 'aplikacja wyłączona' : bridge?.connected ? 'połączono' : 'mostek rozłączony'
  dot.title = !up
    ? 'Sir Code nie działa na tym komputerze.'
    : bridge?.connected
      ? `Sir Code steruje tą przeglądarką (${bridge.browser}).`
      : bridge?.lastError || 'Aplikacja działa, ale mostek sterowania nie jest połączony.'
  if (up) showApp()
}

async function refresh() {
  const [up, bridge] = await Promise.all([appReachable(), bridgeState()])
  paint({ up, bridge })
}

/** Groups this tab under "Sir Code", like the Claude extension does. */
async function groupThisTab() {
  if (busy) return
  busy = true
  try {
    const result = await chrome.runtime.sendMessage({ type: 'sircode-group-tab' })
    if (result?.error) console.warn(result.error)
  } catch {
    /* the worker is asleep; the next click retries */
  } finally {
    busy = false
  }
}

reload.addEventListener('click', () => {
  if (loaded) frame.src = `${appUrl}/`
  void refresh()
})

openTab.addEventListener('click', () => {
  void chrome.tabs.create({ url: `${appUrl}/` })
})

groupButton.addEventListener('click', () => void groupThisTab())

retry.addEventListener('click', () => void refresh())

// The panel is the chat; group the tab it was opened on right away, and again
// when it comes back into view after the person switched away.
void groupThisTab()
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void groupThisTab()
    void refresh()
  }
})

void refresh()
setInterval(() => void refresh(), 5000)
