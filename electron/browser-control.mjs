// Browser Control, running in the desktop process.
//
// The tool schemas live in src/worker/browserTools.ts. This module turns each
// browser_* call into one command for the Chromium extension and formats the
// extension's structured answer for the model. A screenshot comes back as an
// image rather than text, like the Computer Use screenshots.

import { EXTENSION_DIR, getBrowserBridge } from './browser-bridge.mjs'
import { isOwnAddress, leadsToOwn, OWN_ADDRESS } from './ownAddress.mjs'
import { shortText } from '../src/shared/tools/pages.mjs'

export const BROWSER_TOOL_NAMES = [
  'status',
  'tabs',
  'navigate',
  'snapshot',
  'text',
  'click',
  'type',
  'press',
  'scroll',
  'wait',
  'eval',
  'screenshot',
]

/** A preview of a file or an artifact may be opened, the app itself not. */
const LOOK = { look: true }

/** Cuts a text whose secrets are hidden already. */
const clip = (text, limit = 40_000) =>
  text.length > limit ? `${text.slice(0, limit)}\n… [cut: ${text.length - limit} more characters]` : text

const tabLine = (tab) =>
  `${tab.active ? '* ' : '  '}[${tab.id}] ${tab.title || '(untitled)'} — ${tab.url || '(no address)'}`

function tabSummary(tab) {
  if (!tab) return ''
  return `${tab.title || '(untitled)'}\n${tab.url || '(no address)'}`
}

function formatStatus(local, remote) {
  if (!local.clients.length) {
    return [
      'Browser extension: not connected.',
      '',
      `Load it once: open chrome://extensions, turn on Developer mode, choose "Load unpacked" and select:`,
      EXTENSION_DIR,
      '',
      'Then keep Sir Code and the browser open. Chrome, Edge, Brave and other Chromium browsers work.',
    ].join('\n')
  }
  const clients = local.clients.map((client) => `${client.browser}${client.version ? ` ${client.version}` : ''}`).join(', ')
  const lines = [`Browser extension: connected (${clients}).`, `Extension folder: ${EXTENSION_DIR}`]
  if (remote?.tabs !== undefined) lines.push(`Open tabs: ${remote.tabs}.`)
  if (remote?.active) lines.push(`Active tab: ${remote.active.title || '(untitled)'} — ${remote.active.url || ''}`)
  lines.push('Drive it with browser_tabs, browser_navigate, browser_snapshot, browser_click, browser_type, browser_press and browser_scroll.')
  return lines.join('\n')
}

export function formatSnapshot(page, hide) {
  const lines = [
    `Title: ${page.title || '(untitled)'}`,
    `URL: ${page.url || '(no address)'}`,
    page.viewport ? `Viewport: ${page.viewport.width}×${page.viewport.height}, scrolled ${page.scrollY ?? 0}px` : '',
    '',
  ]
  if (page.headings?.length) {
    lines.push('Headings:')
    for (const heading of page.headings.slice(0, 40)) lines.push(`- ${shortText(heading, 184, hide)}`)
    lines.push('')
  }
  if (page.elements?.length) {
    lines.push(`Interactive elements (${page.elements.length}):`)
    for (const element of page.elements) {
      const bits = [`${element.ref}`, element.role || element.tag]
      if (element.name) bits.push(JSON.stringify(shortText(element.name, 160, hide)))
      if (element.type) bits.push(`type=${element.type}`)
      if (element.value && element.type !== 'password') bits.push(`value=${JSON.stringify(shortText(element.value, 120, hide))}`)
      if (element.checked) bits.push('checked')
      if (element.disabled) bits.push('disabled')
      if (element.href) bits.push(`→ ${shortText(element.href, 300, hide)}`)
      lines.push(`- ${bits.join(' ')}`)
    }
    lines.push('')
  }
  if (page.text) {
    lines.push('Visible text:')
    lines.push(clip(hide(page.text), 24_000))
  }
  return clip(hide(lines.join('\n').trim()))
}

function formatEval(value) {
  if (value === null || value === undefined) return 'The script returned nothing.'
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** The tab each chat opened or used last, for each browser; null once it has none any more. No tab is there twice. */
const memories = new WeakMap()
const tabsOf = (bridge) => memories.get(bridge) ?? memories.set(bridge, new Map()).get(bridge)
const TAKEN = 'The active tab is in use by another chat. Open a page with browser_navigate, or pass the tab_id of a tab from browser_tabs.'
/** As many tabs as the extension names at once. */
const MOST_TABS = 200

const GONE = 'The tab this chat used was closed. Nothing was done.'
const OPEN_ONE = 'Open a page with browser_navigate, or pass the tab_id of a tab from browser_tabs.'

/**
 * The parameters with the tab a call without `tab_id` means: the one its chat
 * used last. The active one is only for a chat that never had one; another tab
 * of the person is never taken for one that was closed.
 */
function withTab(name, params, tabs, chat, lastTabs) {
  const opens = name === 'tabs' ? params.action === 'open' : name === 'navigate' && params.new_tab === true
  if (opens || !chat || Number.isInteger(params.tab_id)) return params
  const own = lastTabs.get(chat)
  if (own === undefined) {
    const active = tabs.find((tab) => tab.active)
    if (!active) return params
    if (![...lastTabs.values()].includes(active.id)) return { ...params, tab_id: active.id }
    if (name === 'navigate') return { ...params, new_tab: true }
    throw new Error(TAKEN)
  }
  // One that is not in a full list may still be open; the extension says if it is not.
  if (own !== null && (tabs.length >= MOST_TABS || tabs.some((tab) => tab.id === own))) return { ...params, tab_id: own }
  lastTabs.set(chat, null)
  if (own !== null) throw new Error(`${GONE} ${OPEN_ONE}`)
  if (name === 'navigate') return { ...params, new_tab: true }
  throw new Error(`This chat has no tab any more. ${OPEN_ONE}`)
}

function rememberTab(chat, tab, lastTabs, closed = false) {
  if (!Number.isInteger(tab)) return
  for (const [other, id] of lastTabs) if (id === tab) lastTabs.set(other, null)
  if (chat && !closed) lastTabs.set(chat, tab)
}

/** Runs one browser_* tool; the prefix is removed by the caller. `hide` takes secrets out of a text, `chat` is whose call it is. */
export async function runBrowserTool(name, input = {}, hide = (text) => text, bridge = getBrowserBridge(), chat = '') {
  let params = input && typeof input === 'object' ? input : {}
  const timeout = name === 'wait' ? 40_000 : name === 'navigate' ? 45_000 : 30_000

  if (name === 'status') {
    const local = bridge.status()
    if (!local.clients.length) return { output: formatStatus(local) }
    try {
      const remote = await bridge.command('status', {}, { timeout: 8000 })
      return { output: formatStatus(local, remote) }
    } catch (error) {
      return { output: `${formatStatus(local)}\n\nThe extension did not answer its status check: ${error.message}` }
    }
  }

  // Where the person has Sir Code itself open, the agent could answer its own questions.
  const refuse = () => {
    throw new Error(OWN_ADDRESS)
  }
  if (typeof params.url === 'string' && ((await leadsToOwn(params.url, LOOK)) || (await leadsToOwn(`http://${params.url}`, LOOK)))) refuse()
  const lists = name === 'tabs' && String(params.action || 'list').toLowerCase() === 'list'
  if (!lists) {
    const { tabs = [] } = (await bridge.command('tabs', { action: 'list', limit: MOST_TABS }, { timeout: 8000 })) ?? {}
    params = withTab(name, params, tabs, chat, tabsOf(bridge))
    const meant = tabs.filter((tab) => (Number.isInteger(params.tab_id) ? tab.id === params.tab_id : tab.active))
    if (name !== 'tabs' && name !== 'navigate' && meant.some((tab) => isOwnAddress(tab.url, LOOK))) refuse()
    // Before the command runs, so that another chat does not take the same tab meanwhile.
    rememberTab(chat, params.tab_id, tabsOf(bridge))
  }

  const result = await bridge.command(name, params, { timeout })
  if (!lists) rememberTab(chat, result?.tab?.id, tabsOf(bridge), params.action === 'close')
  if (isOwnAddress(result?.tab?.url, LOOK) || isOwnAddress(result?.url, LOOK)) refuse()

  switch (name) {
    case 'tabs': {
      if (Array.isArray(result?.tabs)) {
        if (!result.tabs.length) return { output: 'No open tabs.' }
        return { output: [`Open tabs (${result.tabs.length}):`, ...result.tabs.map(tabLine)].join('\n') }
      }
      const verb = result?.action || 'done'
      return { output: `${verb}${result?.tab ? `\n${tabSummary(result.tab)}` : ''}` }
    }
    case 'navigate': {
      const stillLoading = result?.loaded === false && !result?.tab?.title
      return { output: `Navigated to ${result?.tab?.url || params.url || 'the page'}${stillLoading ? ' (the page is still loading)' : ''}.\n${tabSummary(result?.tab)}` }
    }
    case 'snapshot': {
      const page = result || {}
      if (params.include_text === false) delete page.text
      return { output: formatSnapshot(page, hide) }
    }
    case 'text': {
      if (!result?.found) throw new Error(result?.error || 'That element is not on the page.')
      return { output: clip(hide(String(result.text ?? '')), Math.max(200, Math.min(60_000, Number(params.max_chars) || 20_000))) }
    }
    case 'click':
      return {
        output: `Clicked ${shortText(result?.target, 240, hide) || 'the target'}${result?.scheduled ? '' : ' and waited'}.\n${tabSummary(result?.tab)}`,
      }
    case 'type':
      return {
        output: `Typed into ${shortText(result?.target, 240, hide) || 'the field'}${params.submit ? ' and submitted' : ''}.\n${tabSummary(result?.tab)}`,
      }
    case 'press':
      return { output: `Pressed ${params.key || 'the key'}.\n${tabSummary(result?.tab)}` }
    case 'scroll':
      return { output: `Scrolled ${result?.direction || params.direction || 'down'}${result?.scrollY !== undefined ? `; now at ${result.scrollY}px` : ''}.` }
    case 'wait':
      return { output: `Condition met after ${result?.ms ?? '?'} ms.\n${tabSummary(result?.tab)}` }
    case 'eval':
      return { output: clip(hide(formatEval(result?.value)), 30_000) }
    case 'screenshot': {
      if (typeof result?.dataUrl !== 'string' || !result.dataUrl.startsWith('data:image/')) {
        return { output: 'The browser returned no screenshot.' }
      }
      return {
        output: `Screenshot of ${result.tab?.title || 'the active tab'} — ${result.tab?.url || ''}`,
        images: [{ name: 'browser-screenshot.png', dataUrl: result.dataUrl }],
      }
    }
    default:
      return { output: typeof result === 'string' ? result : 'Done.' }
  }
}
