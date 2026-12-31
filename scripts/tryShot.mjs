// Tries what the screenshot shortcut needs on this system: that it can be
// registered, that the window in front is found and that it can be captured.
// Runs inside Electron: node_modules/.bin/electron scripts/tryShot.mjs

import { app, BrowserWindow, desktopCapturer, globalShortcut, systemPreferences } from 'electron'

import { activeWindowInfo } from '../electron/activeWindow.mjs'
import { captureFront } from '../electron/frontWindow.mjs'
import { standardShortcut } from '../electron/shotShortcut.mjs'

const TITLE = 'Zażółć – window in front'
const failed = []
const check = (name, good, found) => {
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(found)}`)
  if (!good) failed.push(name)
}
setTimeout(() => {
  console.log('FAIL it took too long')
  app.exit(1)
}, 60_000)

async function tryAll() {
  check('the shortcut is registered', globalShortcut.register(standardShortcut(), () => {}), standardShortcut())
  const open = async (title, x) => {
    const window = new BrowserWindow({ title, x, y: 80, width: 500, height: 400 })
    window.on('page-title-updated', (event) => event.preventDefault())
    await window.loadURL('data:text/html,<body style="background:rgb(200,30,30)">')
    return window
  }
  const front = await open(TITLE, 60)
  await open('Another window', 300)
  app.focus({ steal: true })
  front.show()
  front.moveTop()
  front.focus()
  await new Promise((resolve) => setTimeout(resolve, 2_000))

  const started = Date.now()
  const active = await activeWindowInfo()
  console.log(`asked in ${Date.now() - started} ms`)
  check('the window in front is of this program', active?.pid === process.pid, active)
  const id = Number(/^window:(\d+):/.exec(front.getMediaSourceId())?.[1])
  check('and it is the right one', active?.id === id, { found: active?.id, id })

  const allowed = process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('screen') === 'granted'
  if (!allowed) console.log('skip the picture: macOS has not allowed this program to record the screen')
  else {
    const { source, image, looks } = await captureFront({ active, look: () => desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1_000, height: 800 } }) })
    check('the captured window is that one', source?.name === TITLE, source && [source.id, source.name])
    const { width, height } = image?.getSize() ?? { width: 0, height: 0 }
    // A pixel in the lower half, under any title bar.
    const at = (Math.floor(height * 0.7) * width + Math.floor(width / 2)) * 4
    const [blue, , red] = image?.toBitmap().subarray(at, at + 4) ?? []
    check('and it has its picture', red > 150 && blue < 100, { width, height, red, blue, looks })
  }
  app.exit(failed.length ? 1 : 0)
}

// Electron is ready only once this file has run to its end.
app.whenReady().then(tryAll).catch((error) => {
  console.log('FAIL', error)
  app.exit(1)
})
