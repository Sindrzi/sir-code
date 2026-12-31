// The window has no system bar: the page draws its own in the app's colours.
// This is what that bar needs from the window: its buttons, its state and the menu.

/** "CommandOrControl+Shift+Z" as it is printed on the keys. */
export const keysOf = (accelerator) =>
  String(accelerator ?? '')
    .replace(/CommandOrControl|CmdOrCtrl|Control/gi, 'Ctrl')
    .replace(/^Shift\+Ctrl\b/, 'Ctrl+Shift')
    .replace(/\bPlus\b/i, '+')

/** The application menu as plain data. `id` is the way to an item, for `itemAt`. */
export const readMenu = (menu) =>
  (menu?.items ?? []).flatMap((group, at) =>
    group.visible === false || !group.submenu
      ? []
      : [
          {
            label: group.label,
            items: group.submenu.items.flatMap((item, index) =>
              item.visible === false
                ? []
                : item.type === 'separator'
                  ? [{ separator: true }]
                  : [{ id: `${at}.${index}`, label: item.label, keys: keysOf(item.accelerator || item.getDefaultRoleAccelerator?.()), enabled: item.enabled !== false }],
            ),
          },
        ],
  )

export const itemAt = (menu, id) => {
  const [group, index] = String(id).split('.').map(Number)
  return menu?.items?.[group]?.submenu?.items?.[index] ?? null
}

/** The options of a window whose bar is the page's. macOS keeps its three buttons. */
export const barOptions = (platform, dark) => ({
  backgroundColor: dark ? '#201e1a' : '#f8f7f3',
  ...(platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 13 } } : { frame: false }),
})

const stateOf = (window) => ({ maximized: window.isMaximized(), full: window.isFullScreen(), focused: window.isFocused() })

export function followWindow(window) {
  const tell = () => {
    if (!window.isDestroyed()) window.webContents.send('sircode:window-state', stateOf(window))
  }
  for (const event of ['maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen', 'focus', 'blur']) window.on(event, tell)
}

const ACTIONS = {
  minimize: (window) => window.minimize(),
  // Out of full screen first: there it is the only button that leads back.
  maximize: (window) => (window.isFullScreen() ? window.setFullScreen(false) : window.isMaximized() ? window.unmaximize() : window.maximize()),
  close: (window) => window.close(),
}

export function serveWindowBar({ ipcMain, BrowserWindow, Menu, webContents }) {
  const own = (event) => BrowserWindow.fromWebContents(event.sender)
  ipcMain.handle('sircode:window-state', (event) => {
    const window = own(event)
    return window ? stateOf(window) : null
  })
  ipcMain.handle('sircode:window-do', (event, action) => {
    const window = own(event)
    if (window && Object.hasOwn(ACTIONS, action)) ACTIONS[action](window)
  })
  ipcMain.handle('sircode:window-color', (event, color) => {
    if (/^#[0-9a-f]{6}$/i.test(color)) own(event)?.setBackgroundColor(color)
  })
  ipcMain.handle('sircode:menu', () => readMenu(Menu.getApplicationMenu()))
  ipcMain.handle('sircode:menu-run', (event, id) => {
    const item = itemAt(Menu.getApplicationMenu(), id)
    if (item?.enabled) item.click({}, own(event), webContents.getFocusedWebContents() ?? event.sender)
  })
}
