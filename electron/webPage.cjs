// Stands in every page of the sidebar browser before its first script: the
// preload script of the page, and through the debugger in the frames of one an
// agent works in. When the focus that an agent's page only believed in ends, no
// script hears of it, so its menus stay open. The guard says when that is.
;(() => {
  let ending = false
  const stop = (event) => ending && event.stopImmediatePropagation()
  for (const type of ['blur', 'focusout']) window.addEventListener(type, stop, true)
  window.addEventListener('sircode-focus-ends', () => (ending = true))
  window.addEventListener('sircode-focus-ended', () => (ending = false))
})()

// Only as the page's preload script, not where the text above is run inside frames:
// the page's notifications are handed to the app, which shows them in the browser.
;(() => {
  if (typeof module !== 'object' || typeof require !== 'function') return
  const { contextBridge, ipcRenderer } = require('electron')
  const clicks = new Map()
  ipcRenderer.on('sircode:page-notify-click', (_event, n) => clicks.get(n)?.())
  const bridge = {
    state: () => ipcRenderer.sendSync('sircode:page-notify-state'),
    ask: () => ipcRenderer.invoke('sircode:page-notify-ask'),
    show: (title, body, onClick) => {
      // Frames of one page count on their own, so a number must not repeat among them.
      const n = Math.floor(Math.random() * 1e12)
      clicks.set(n, onClick)
      ipcRenderer.send('sircode:page-notify', { n, title, body })
    },
    folderWaiting: () => ipcRenderer.invoke('sircode:page-folder-waiting'),
    folderAsk: () => ipcRenderer.invoke('sircode:page-folder-ask'),
  }
  contextBridge.executeInMainWorld({
    // Runs in the page: it can use nothing from around it.
    func: (app) => {
      // Changing a chosen file or folder: the person is asked on a card, which
      // Electron itself cannot wait for.
      const handle = window.FileSystemHandle?.prototype
      if (handle?.queryPermission) {
        const query = handle.queryPermission
        const request = handle.requestPermission
        const writes = (options) => options?.mode === 'readwrite'
        const readwrite = { mode: 'readwrite' }
        const obtain = async (target) => (await query.call(target, readwrite)) === 'granted' || ((await app.folderAsk()) && (await query.call(target, readwrite)) === 'granted')
        handle.queryPermission = async function (options) {
          const state = await query.call(this, options)
          return state !== 'granted' && writes(options) && (await app.folderWaiting()) ? 'prompt' : state
        }
        handle.requestPermission = async function (options) {
          if (!writes(options)) return request.call(this, options)
          return (await obtain(this)) ? 'granted' : 'denied'
        }
        const pick = window.showDirectoryPicker
        if (pick) {
          window.showDirectoryPicker = async function (options) {
            if (!writes(options)) return pick.call(this, options)
            const folder = await pick.call(this, { ...options, mode: 'read' })
            if (!(await obtain(folder))) throw new DOMException('The user denied write access.', 'AbortError')
            return folder
          }
        }
        // A page that writes without asking first is asked about then, and the step is done again.
        const again = (type, name, changes = () => true) => {
          const own = window[type]?.prototype[name]
          if (!own) return
          window[type].prototype[name] = async function (...args) {
            try {
              return await own.apply(this, args)
            } catch (error) {
              if (error?.name !== 'NotAllowedError' || !changes(args) || !(await app.folderAsk())) throw error
              return own.apply(this, args)
            }
          }
        }
        again('FileSystemFileHandle', 'createWritable')
        again('FileSystemDirectoryHandle', 'getFileHandle', (args) => args[1]?.create)
        again('FileSystemDirectoryHandle', 'getDirectoryHandle', (args) => args[1]?.create)
        again('FileSystemDirectoryHandle', 'removeEntry')
      }
      if (!window.Notification) return
      class PageNotification extends EventTarget {
        constructor(title, options = {}) {
          if (arguments.length === 0) throw new TypeError('Notification needs a title.')
          super()
          Object.assign(this, { title: String(title), body: String(options.body ?? ''), tag: String(options.tag ?? ''), data: options.data ?? null, onclick: null, onshow: null, onclose: null, onerror: null })
          const fire = (type) => {
            const event = new Event(type)
            this.dispatchEvent(event)
            this[`on${type}`]?.call(this, event)
          }
          setTimeout(() => {
            if (app.state() !== 'granted') return fire('error')
            app.show(this.title, this.body, () => fire('click'))
            fire('show')
          })
        }
        close() {}
        static get permission() {
          return app.state()
        }
        static requestPermission(done) {
          return app.ask().then((state) => (done?.(state), state))
        }
      }
      Object.defineProperty(PageNotification, 'name', { value: 'Notification' })
      window.Notification = PageNotification
      if (window.ServiceWorkerRegistration) {
        window.ServiceWorkerRegistration.prototype.showNotification = async function (title, options = {}) {
          if (app.state() !== 'granted') throw new TypeError('No notification permission has been granted.')
          app.show(String(title), String(options.body ?? ''), () => {})
        }
      }
    },
    args: [bridge],
  })
})()
