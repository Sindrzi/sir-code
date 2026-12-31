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
  let seq = 0
  ipcRenderer.on('sircode:page-notify-click', (_event, n) => clicks.get(n)?.())
  const bridge = {
    state: () => ipcRenderer.sendSync('sircode:page-notify-state'),
    ask: () => ipcRenderer.invoke('sircode:page-notify-ask'),
    show: (title, body, onClick) => {
      const n = ++seq
      clicks.set(n, onClick)
      ipcRenderer.send('sircode:page-notify', { n, title, body })
    },
  }
  contextBridge.executeInMainWorld({
    // Runs in the page: it can use nothing from around it.
    func: (app) => {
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
