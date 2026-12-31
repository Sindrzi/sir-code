// What a page of the sidebar browser may ask while an agent works in it: it
// opens nothing over the app and gets no permissions. The agent hears about it
// with its next result.

import fs from 'node:fs'
import path from 'node:path'

import { within } from './webInput.mjs'

/** The preload script of every page; frames get its text through the debugger. */
export const PAGE_SCRIPT = new URL('webPage.cjs', import.meta.url)
const LISTENER = fs.readFileSync(PAGE_SCRIPT, 'utf8')

const short = (text) => (text.length > 300 ? `${text.slice(0, 300)}…` : text)
/** What the agent reads about a dialog of its page. */
export const dialogNote = ({ type, message = '' }) => {
  if (type === 'beforeunload') return 'The page asked whether to leave it. It was left.'
  if (type === 'print') return 'The page wanted to print. Nothing was printed.'
  if (type === 'alert') return `The page said: “${short(message)}”`
  return `The page asked: “${short(message)}” It was answered with ${type === 'prompt' ? 'nothing' : 'Cancel'}. To answer otherwise, set window.${type} = () => ${type === 'prompt' ? '"your answer"' : 'true'} with web_eval and do the step again.`
}
/** Harmless, and expected to work everywhere. */
const FREE = new Set(['clipboard-sanitized-write', 'storage-access', 'top-level-storage-access'])
/** Fine for a page the person looks at. */
const FREE_FOR_PERSON = new Set(['fullscreen', 'pointerLock', 'keyboardLock'])
const NAMES = { media: 'to use the camera or microphone', geolocation: 'to know your location', notifications: 'to show notifications', 'clipboard-read': 'to read the clipboard', openExternal: 'to open another program' }
/**
 * The app's own window. Its pages use the microphone for dictation, but no
 * camera. A preview shown in it is a page like any other, and has nobody who
 * could be asked for it.
 */
export function windowMay(permission, own, kinds = []) {
  if (!own) return FREE.has(permission) || FREE_FOR_PERSON.has(permission)
  return permission !== 'media' || !kinds.includes('video')
}
/** What the person reads when they look at the page. */
const TOLD = { alert: 'Message closed', confirm: 'Question refused', prompt: 'Question refused', print: 'Printing refused', download: 'Download refused', file: 'File choice refused', permission: 'Permission refused' }
/**
 * `prompt` does not exist in Electron, and `print` opens a dialog of the system.
 * In an agent's page both only say that they were called, as a question that
 * begins with this.
 */
const MARK = '\u0001sircode-'
const QUIET = `(() => {
  if (window.__sircodeOwn) return;
  const { prompt, print, confirm } = window;
  const mine = {
    prompt: (message) => { confirm('${MARK}prompt:' + (message === undefined ? '' : message)); return null },
    print: () => void confirm('${MARK}print:'),
  };
  Object.assign(window, mine);
  Object.defineProperty(window, '__sircodeOwn', { configurable: true, value: () => {
    if (window.prompt === mine.prompt) window.prompt = prompt;
    if (window.print === mine.print) window.print = print;
    delete window.__sircodeOwn;
  } });
})()`
/** What a page opened, and the text in it. */
const askedFor = ({ dialogType, messageText }) => {
  const [, type, message] = messageText.startsWith(MARK) ? (/^(prompt|print):([^]*)$/.exec(messageText.slice(MARK.length)) ?? []) : []
  return type ? { type, message } : { type: dialogType, message: messageText }
}
/** Whether `file` is `folder` or lies in it. */
const inside = (folder, file) => file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)
const hostOf = (url) => (URL.canParse(url) ? new URL(url).host : 'A page')

/**
 * `agents(id)` says whether an agent works in that page, `ask` puts a question
 * to the person and answers whether they allow it, `tell(id, text)` says a line
 * to the person who looks at the page.
 */
export function createWebGuard({ agents, ask, tell = () => {} }) {
  const notes = new Map()
  const on = new Set()
  /** The pages that are just getting their own functions back. */
  const givingBack = new Map()
  /** The pages told that they have the focus. */
  const believes = new Set()
  /** The frames of another site in each page, by their session of the debugger. */
  const inner = new Map()
  const sessions = new WeakSet()
  /** The files each session's sites may change, and those they wait to hear about. */
  const folders = new WeakMap()
  const note = (id, text) => {
    const list = notes.get(id) ?? notes.set(id, []).get(id)
    list.push(text)
    if (list.length > 10) list.shift()
  }
  const over = (id) => {
    inner.delete(id)
    believes.delete(id)
    return on.delete(id)
  }
  const refused = (id, what, text) => {
    note(id, text)
    tell(id, `${TOLD[what]}: an agent is using this page.`)
  }

  /** The rules for a page, or for a frame of another site in it, from its first script on. */
  const settle = (contents, session) => {
    const send = (method, params) => contents.debugger.sendCommand(method, params, session)
    return Promise.all([
      send('Page.enable'),
      send('Page.setInterceptFileChooserDialog', { enabled: true }),
      send('Page.addScriptToEvaluateOnNewDocument', { source: QUIET, runImmediately: true }),
      send('Page.addScriptToEvaluateOnNewDocument', { source: LISTENER, runImmediately: true }),
      // Workers too: one that a filter leaves out is held as well, and nobody hears of it.
      send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
      session && believes.has(contents.id) && send('Emulation.setFocusEmulationEnabled', { enabled: true }),
      session && send('Runtime.runIfWaitingForDebugger'),
    ]).catch(() => {})
  }

  /** Says it to the listener in every frame; one that hangs does not answer. */
  const inFrames = (contents, name) => within(500, Promise.allSettled(contents.mainFrame.framesInSubtree.map(async (frame) => frame.executeJavaScript(`void dispatchEvent(new Event('${name}'))`))))
  const believe = async (contents, enabled) => {
    believes[enabled ? 'add' : 'delete'](contents.id)
    const all = [undefined, ...(inner.get(contents.id) ?? [])]
    if (!enabled) await inFrames(contents, 'sircode-focus-ends')
    await within(1000, Promise.allSettled(all.map((session) => contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled }, session))))
    if (!enabled && !contents.isDestroyed()) await inFrames(contents, 'sircode-focus-ended')
  }

  /** The rules for a page's session. The person's own pages ask; what was allowed holds until the app ends. */
  const watchSession = (session) => {
    if (sessions.has(session)) return
    sessions.add(session)
    const allowed = new Set()
    const files = { answers: [], waiting: new Map() }
    folders.set(session, files)
    /**
     * Electron takes the answer about a file only at once. So it is "no" until the
     * person has said otherwise, and the page's script then asks them and looks again.
     */
    const mayUse = (host, { fileAccessType, filePath = '', isDirectory }) => {
      // Reading is what the person gave by choosing it.
      if (fileAccessType !== 'writable') return true
      const known = files.answers.find((entry) => entry.host === host && (entry.allow ? inside(entry.file, filePath) : entry.file === filePath))
      if (known) return known.allow
      if (files.waiting.get(host)?.file !== filePath) files.waiting.set(host, { file: filePath, isDirectory })
      return false
    }
    session.on('will-download', (event, item, contents) => {
      if (!contents || !agents(contents.id)) return
      event.preventDefault()
      refused(contents.id, 'download', `The page started a download (${short(item.getFilename())}). Downloads are not saved from this browser: get the file another way, for example with a command, if it is needed.`)
    })
    session.setPermissionRequestHandler((contents, permission, answer, details) => {
      const agent = !contents || agents(contents.id)
      if (FREE.has(permission) || (!agent && FREE_FOR_PERSON.has(permission))) return answer(true)
      const name = NAMES[permission]
      if (agent) {
        if (contents && name) refused(contents.id, 'permission', `The page asked for ${permission}. It was refused.`)
        return answer(false)
      }
      const from = details.securityOrigin || details.requestingUrl || contents.getURL()
      if (permission === 'fileSystem') return answer(mayUse(hostOf(from), details))
      const key = `${hostOf(from)} ${permission} ${(details.mediaTypes ?? []).join()}`
      if (allowed.has(key) && permission !== 'openExternal') return answer(true)
      if (!name) return answer(false)
      ask(`${hostOf(from)} wants ${name}.`, contents.id).then(
        (allow) => {
          if (allow) allowed.add(key)
          answer(allow)
        },
        () => answer(false),
      )
    })
    session.setPermissionCheckHandler((contents, permission, origin, details) => {
      if (FREE.has(permission)) return true
      if (contents && agents(contents.id)) return false
      if (permission === 'fileSystem') return mayUse(hostOf(origin), details ?? {})
      return FREE_FOR_PERSON.has(permission) || [...allowed].some((key) => key.startsWith(`${hostOf(origin)} ${permission} `))
    })
  }

  return {
    note,
    /** Whether a site still waits to hear about a file it wanted to change. */
    folderWaiting: (contents, origin) => !agents(contents.id) && Boolean(folders.get(contents.session)?.waiting.has(hostOf(origin))),
    /** Asks the person about it. */
    async askFolder(contents, origin) {
      const host = hostOf(origin)
      const files = folders.get(contents.session)
      const wanted = files?.waiting.get(host)
      if (!wanted || agents(contents.id)) return false
      wanted.answer ??= ask(`${host} wants to change ${wanted.isDirectory ? 'the files in the folder' : 'the file'} ${wanted.file}.`, contents.id).then((allow) => {
        files.answers.push({ host, file: wanted.file, allow: Boolean(allow) })
        if (files.waiting.get(host) === wanted) files.waiting.delete(host)
        return Boolean(allow)
      })
      return wanted.answer
    },
    /** What happened in a page since the last time, for the agent. */
    take(id) {
      const list = notes.get(id) ?? []
      notes.delete(id)
      return list
    },
    forget(id) {
      notes.delete(id)
      over(id)
      givingBack.delete(id)
    },
    /** A page was made. */
    watch(contents) {
      watchSession(contents.session)
      const { id } = contents
      contents.on('will-prevent-unload', (event) => {
        if (!agents(id)) return
        event.preventDefault()
        note(id, dialogNote({ type: 'beforeunload' }))
      })
      // Electron's own listener opens a box over the app, also when the debugger
      // has answered. Whose page it is counts at the moment of each question.
      const boxes = contents.listeners('-run-dialog')
      contents.removeAllListeners('-run-dialog')
      contents.on('-run-dialog', (info, answer) => {
        if (!agents(id)) return boxes.forEach((box) => box.call(contents, info, answer))
        const asked = askedFor(info)
        refused(id, asked.type, dialogNote(asked))
        answer(asked.type === 'alert', '')
      })
      contents.debugger.on('detach', () => over(id))
      contents.debugger.on('message', (_event, method, params) => {
        // At once is too soon: the frame would wait for good.
        if (method === 'Target.attachedToTarget') {
          const { sessionId, targetInfo } = params
          const frame = targetInfo.type === 'iframe'
          if (frame) (inner.get(id) ?? inner.set(id, new Set()).get(id)).add(sessionId)
          setImmediate(() => (frame ? settle(contents, sessionId) : contents.debugger.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {})))
        }
        if (method === 'Target.detachedFromTarget') inner.get(id)?.delete(params.sessionId)
        if (method === 'Page.fileChooserOpened') refused(id, 'file', 'The page asked to choose a file. That is not possible in this browser.')
      })
    },
    /**
     * An agent works in the page: what it opens is answered. One that nobody
     * sees also believes that it has the focus, so menus, fields and copying
     * work as for a person. On screen it must not: a click of the person there
     * does not always give it the keyboard then.
     */
    async start(contents, hidden) {
      if (contents.debugger.isAttached() && believes.has(contents.id) !== hidden) await believe(contents, hidden)
      if (on.has(contents.id)) return
      on.add(contents.id)
      try {
        if (givingBack.has(contents.id)) await within(1000, givingBack.get(contents.id))
        if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
        await within(2000, settle(contents))
      } catch {
        on.delete(contents.id)
        return
      }
      if (hidden) await this.start(contents, hidden)
    },
    /**
     * Does something in a page as if it had the focus. One on screen believes so
     * only meanwhile. It does not hear that it is over: its menus stay open.
     */
    async withFocus(contents, act) {
      if (believes.has(contents.id) || !contents.debugger.isAttached()) return await act()
      let pressed = false
      const press = (_event, { type }) => (pressed ||= type === 'mouseDown')
      contents.on('before-mouse-event', press)
      await believe(contents, true)
      try {
        const result = await act()
        // For what the page does with a moment's delay, such as copying.
        await new Promise((resolve) => setTimeout(resolve, 150))
        return result
      } finally {
        if (!contents.isDestroyed()) {
          if (contents.debugger.isAttached()) await believe(contents, false)
          contents.removeListener('before-mouse-event', press)
          // The person clicked there meanwhile: the page has not noticed.
          if (pressed) contents.focus()
        }
      }
    },
    /** The page is the person's again. */
    stop(contents) {
      const { id } = contents
      if (contents.isDestroyed()) return void over(id)
      if (givingBack.has(id)) return
      const ending = believes.has(id) && believe(contents, false)
      const had = over(id)
      if (!ending && contents.debugger.isAttached()) contents.debugger.detach()
      if (!had) return
      const done = (async () => {
        await ending
        if (contents.isDestroyed()) return
        if (ending && contents.debugger.isAttached()) contents.debugger.detach()
        await Promise.allSettled(contents.mainFrame.framesInSubtree.map(async (frame) => frame.executeJavaScript('window.__sircodeOwn?.()')))
      })().finally(() => givingBack.get(id) === done && givingBack.delete(id))
      givingBack.set(id, done)
    },
    /** Ends a page that does not answer any more, so that it can load again. True when it had to. */
    async free(contents) {
      const send = () => contents.debugger.sendCommand('Runtime.evaluate', { expression: '0' })
      if (!contents.debugger.isAttached() || (await within(2000, send()))) return false
      const over = new Promise((resolve) => contents.once('render-process-gone', resolve))
      contents.forcefullyCrashRenderer()
      await within(2000, over)
      return true
    },
  }
}
