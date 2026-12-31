// What an agent is told about dialogs of its page, and the keys it presses.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// @ts-expect-error plain ESM module of the desktop app
import { createWebGuard, dialogNote, PAGE_SCRIPT } from '../electron/webGuard.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { keyEvent, webInput } from '../electron/webInput.mjs'

test('the agent reads what a dialog asked and how to answer it otherwise', () => {
  expect(dialogNote({ type: 'confirm', message: 'Delete everything?' })).toContain('“Delete everything?” It was answered with Cancel. To answer otherwise, set window.confirm = () => true')
  expect(dialogNote({ type: 'alert', message: 'Saved' })).toBe('The page said: “Saved”')
  expect(dialogNote({ type: 'prompt', message: 'Name' })).toContain('answered with nothing')
})

type Listener = (...args: any[]) => void
/** A page as Electron has it, as far as it is used here. */
const page = (id: number, log: string[] = []) => {
  const on = new Map<string, Set<Listener>>()
  const events = {
    on: (name: string, listener: Listener) => void (on.get(name) ?? on.set(name, new Set()).get(name)!).add(listener),
    listeners: (name: string) => [...(on.get(name) ?? [])],
    removeAllListeners: (name: string) => void on.delete(name),
  }
  const emit = (name: string, ...args: any[]) => [...(on.get(name) ?? [])].forEach((listener) => listener(...args))
  let attached = false
  return {
    id,
    log,
    emit,
    ...events,
    isDestroyed: () => false,
    removeListener: (name: string, listener: Listener) => void on.get(name)?.delete(listener),
    focus: () => void log.push('focus'),
    executeJavaScript: async (): Promise<unknown> => null,
    mainFrame: { framesInSubtree: [{ executeJavaScript: async (script: string) => void log.push(script) }] },
    session: { on: events.on, setPermissionRequestHandler: (handler: Listener) => events.on('ask', handler), setPermissionCheckHandler: (handler: (...args: any[]) => boolean) => events.on('check', handler) },
    debugger: {
      on: events.on,
      removeListener: (name: string, listener: Listener) => void on.get(name)?.delete(listener),
      isAttached: () => attached,
      attach: () => void (attached = true),
      detach: () => void (attached = false),
      sendCommand: async (method: string, params?: { enabled?: boolean }, session?: string) => (log.push([session, method, method.startsWith('Emulation') ? params?.enabled : undefined].filter((part) => part !== undefined).join(' ')), {}),
    },
  }
}

test('what an agent’s page opens is refused and both are told; a page of the person asks them', async () => {
  const agent = new Set([1])
  const questions: string[] = []
  const told: string[] = []
  const guard = createWebGuard({ agents: (id: number) => agent.has(id), ask: async (question: string) => (questions.push(question), true), tell: (_id: number, text: string) => told.push(text) })
  const one = page(1)
  /** The boxes Electron opens itself. */
  const boxes: string[] = []
  one.on('-run-dialog', ({ dialogType }) => boxes.push(dialogType))
  guard.watch(one)
  const dialog = (type: string, messageText = 'x') => {
    const answers: boolean[] = []
    one.emit('-run-dialog', { dialogType: type, messageText }, (accept: boolean) => answers.push(accept))
    return answers
  }
  expect([dialog('alert'), dialog('confirm')]).toEqual([[true], [false]])
  expect(boxes).toEqual([])
  expect(guard.take(1)).toHaveLength(2)
  expect(guard.take(1)).toEqual([])
  // Calls of prompt and print arrive as a question with a mark.
  dialog('confirm', '\u0001sircode-prompt:Name')
  dialog('confirm', '\u0001sircode-print:')
  expect(guard.take(1)).toEqual([expect.stringContaining('“Name” It was answered with nothing'), 'The page wanted to print. Nothing was printed.'])
  expect(told).toEqual(['Message closed', 'Question refused', 'Question refused', 'Printing refused'].map((text) => `${text}: an agent is using this page.`))

  let kept = 0
  const download = () => one.emit('will-download', { preventDefault: () => kept++ }, { getFilename: () => 'a.zip' }, one)
  const asks = (permission: string) => new Promise<boolean>((answer) => one.emit('ask', one, permission, answer, { requestingUrl: 'https://a.test/' }))
  const four = () => Promise.all(['notifications', 'geolocation', 'media', 'fullscreen'].map(asks))
  told.length = 0
  download()
  expect(kept).toBe(1)
  expect(guard.take(1)[0]).toContain('a.zip')
  expect(await four()).toEqual([false, false, false, false])
  expect(questions).toEqual([])
  expect(told.slice(0, 2)).toEqual(['Download refused: an agent is using this page.', 'Permission refused: an agent is using this page.'])
  agent.clear()
  told.length = 0
  download()
  expect(kept).toBe(1)
  expect(await four()).toEqual([true, true, true, true])
  expect(questions).toEqual(['a.test wants to show notifications.', 'a.test wants to know your location.', 'a.test wants to use the camera or microphone.'])
  expect(dialog('confirm')).toEqual([])
  expect(boxes).toEqual(['confirm'])
  expect(told).toEqual([])
})

test('a frame of another site has the rules before it runs, and the page gets its own functions back', async () => {
  const guard = createWebGuard({ agents: () => true, ask: async () => true })
  const one = page(1)
  guard.watch(one)
  await guard.start(one, false)
  one.log.length = 0
  one.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'frame', targetInfo: { type: 'iframe' } })
  // At once would leave the frame waiting for good.
  expect(one.log).toEqual([])
  await new Promise((resolve) => setImmediate(resolve))
  expect(one.log).toContain('frame Page.addScriptToEvaluateOnNewDocument')
  expect(one.log.at(-1)).toBe('frame Runtime.runIfWaitingForDebugger')
  one.log.length = 0
  guard.stop(one)
  guard.stop(one)
  await Promise.resolve()
  expect(one.log).toEqual(['window.__sircodeOwn?.()'])
})

test('a page on screen has the focus only while the agent acts in it', async () => {
  const guard = createWebGuard({ agents: () => true, ask: async () => true })
  const one = page(1)
  guard.watch(one)
  await guard.start(one, false)
  one.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'frame', targetInfo: { type: 'iframe' } })
  await new Promise((resolve) => setImmediate(resolve))
  const act = async (press = false) => {
    one.log.length = 0
    expect(await guard.withFocus(one, async () => (press && one.emit('before-mouse-event', {}, { type: 'mouseDown' }), one.log.push('act'), 'done'))).toBe('done')
    return [...one.log]
  }
  const believe = 'Emulation.setFocusEmulationEnabled'
  // Only our listener in the page hears that it is over. Nothing pauses the page.
  const ends = (name: string) => `void dispatchEvent(new Event('sircode-focus-${name}'))`
  const all = [`${believe} true`, `frame ${believe} true`, 'act', ends('ends'), `${believe} false`, `frame ${believe} false`, ends('ended')]
  expect(await act()).toEqual(all)
  // The person clicked there meanwhile.
  expect(await act(true)).toEqual([...all, 'focus'])
  await guard.start(one, true)
  expect(await act()).toEqual(['act'])
})

test('the listener of the page stops a blur only while the focus of the agent ends', () => {
  const on = new Map<string, (event?: unknown) => void>()
  new Function('window', readFileSync(PAGE_SCRIPT, 'utf8'))({ addEventListener: (name: string, listener: () => void) => on.set(name, listener) })
  let stopped = 0
  const leave = () => ['blur', 'focusout'].forEach((name) => on.get(name)!({ stopImmediatePropagation: () => stopped++ }))
  leave()
  expect(stopped).toBe(0)
  on.get('sircode-focus-ends')!()
  leave()
  expect(stopped).toBe(2)
  on.get('sircode-focus-ended')!()
  leave()
  expect(stopped).toBe(2)
})

test('workers of the page are let go at once', async () => {
  const guard = createWebGuard({ agents: () => true, ask: async () => true })
  const one = page(1)
  const attach: any[] = []
  const send = one.debugger.sendCommand
  one.debugger.sendCommand = async (method: string, params?: any, session?: string) => (method === 'Target.setAutoAttach' && attach.push(params), send(method, params, session))
  guard.watch(one)
  await guard.start(one, false)
  // With a filter Chromium holds the workers it leaves out too, and tells nobody.
  expect(attach).toEqual([{ autoAttach: true, waitForDebuggerOnStart: true, flatten: true }])
  one.log.length = 0
  for (const type of ['worker', 'shared_worker', 'service_worker']) one.emit('message', {}, 'Target.attachedToTarget', { sessionId: type, targetInfo: { type } })
  await new Promise((resolve) => setImmediate(resolve))
  expect(one.log).toEqual(['worker', 'shared_worker', 'service_worker'].map((type) => `${type} Runtime.runIfWaitingForDebugger`))
})

test('a click presses nothing real, and goes on in the frame it hits', async () => {
  const sent: string[] = []
  const frame = (name: string, answer: unknown, frames: unknown[] = []) => ({ frames, executeJavaScript: async (script: string, gesture: boolean) => (sent.push(`${name} ${script.slice(script.lastIndexOf('('))} ${gesture}`), answer) })
  const page = (mainFrame: unknown, leaves = false) => ({ mainFrame, sendInputEvent: ({ type }: { type: string }) => sent.push(type), executeJavaScript: async () => 0, once: (_name: string, left: () => void) => leaves && setTimeout(left), removeListener: () => {} })
  const inner = frame('inner', { note: 'The slider is at 5 now.' })
  expect(await webInput.click(page(frame('page', { frame: 1, x: 3, y: 4 }, [frame('other', null), inner])), 30, 40)).toBe('The slider is at 5 now.')
  expect(sent).toEqual(['mouseMove', 'page (30, 40) true', 'inner (3, 4) true'])
  // One that leaves the page on the press never answers.
  const start = Date.now()
  expect(await webInput.click(page({ frames: [], executeJavaScript: () => new Promise(() => {}) }, true), 1, 1)).toBe('')
  expect(Date.now() - start).toBeLessThan(1000)
})

test('text goes into the frame that has the focus', async () => {
  const typed: string[] = []
  const frame = (name: string, inside: number, frames: unknown[] = []) => ({ frames, executeJavaScript: async (script: string) => (script.includes('execCommand') ? typed.push(`${name} ${script}`) : inside) })
  const contents = (inside: number) => ({ mainFrame: frame('page', inside, [frame('inner', -1)]), insertText: async (text: string) => typed.push(text), executeJavaScript: async () => 0 })
  await webInput.text(contents(-1), 'a')
  await webInput.text(contents(0), "b'")
  expect(typed).toEqual(['a', `inner document.execCommand('insertText', false, "b'")`])
})

test('what keeps Tab in the page stays until the page had the key', async () => {
  const run = async (seen: boolean) => {
    const scripts: string[] = []
    await webInput.key({ sendInputEvent: () => {}, executeJavaScript: async (script: string) => (scripts.push(script), script.endsWith('.seen') && seen) }, keyEvent('Tab'))
    return scripts.some((script) => script.includes('delete window.__sircodeStops'))
  }
  expect([await run(true), await run(false)]).toEqual([true, false])
})

test('names of keys', () => {
  expect(keyEvent('Enter', [], false)).toEqual({ keyCode: 'Return', modifiers: [], types: '\r', edit: null })
  expect(keyEvent('up')).toMatchObject({ keyCode: 'Up', types: null })
  expect(keyEvent('a', ['control'], false)).toEqual({ keyCode: 'A', modifiers: ['control'], types: null, edit: null })
  expect(keyEvent('a', ['meta'], true).edit).toBe('selectAll')
  expect(keyEvent('nothing')).toBeNull()
})

test('a change of a folder is refused until the person allows it on a card', async () => {
  const questions: string[] = []
  const guard = createWebGuard({ agents: (id: number) => id === 9, ask: async (question: string) => (questions.push(question), !question.includes('private')) })
  const one = page(7)
  let check: (...args: any[]) => boolean = () => false
  one.session.setPermissionCheckHandler = (handler: (...args: any[]) => boolean) => void (check = handler)
  guard.watch(one)
  const may = (filePath: string, origin = 'https://a.test', id = 7, fileAccessType = 'writable') => check({ id }, 'fileSystem', origin, { filePath, isDirectory: true, fileAccessType })
  expect(may('/home/me/site', 'https://a.test', 7, 'readable')).toBe(true)
  expect(await guard.askFolder(one, 'https://a.test')).toBe(false)
  expect(may('/home/me/site')).toBe(false)
  expect(guard.folderWaiting(one, 'https://a.test')).toBe(true)
  expect(questions).toEqual([])
  expect(await Promise.all([guard.askFolder(one, 'https://a.test'), guard.askFolder(one, 'https://a.test')])).toEqual([true, true])
  expect(questions).toEqual(['a.test wants to change the files in the folder /home/me/site.'])
  expect(may('/home/me/site/index.html')).toBe(true)
  expect(may('/home/me/site', 'https://b.test')).toBe(false)
  may('/home/me/private')
  expect(await guard.askFolder(one, 'https://a.test')).toBe(false)
  expect(may('/home/me/private')).toBe(false)
  expect(guard.folderWaiting(one, 'https://a.test')).toBe(false)
  expect(may('/home/me/site', 'https://a.test', 9)).toBe(false)
})
