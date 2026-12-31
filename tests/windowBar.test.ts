import { expect, test } from 'bun:test'

import { barOptions, itemAt, keysOf, readMenu } from '../electron/windowBar.mjs'

const menu = {
  items: [
    {
      label: 'File',
      submenu: {
        items: [
          { type: 'normal', label: 'Open', enabled: true, accelerator: 'CmdOrCtrl+O' },
          { type: 'separator' },
          { type: 'normal', label: 'Secret', visible: false },
          { type: 'normal', label: 'Quit', enabled: false, getDefaultRoleAccelerator: () => 'CommandOrControl+Q' },
        ],
      },
    },
    { label: 'Hidden', visible: false, submenu: { items: [] } },
  ],
}

test('the menu reaches the page as data, and an id leads back to the same item', () => {
  const read = readMenu(menu)
  expect(read).toEqual([
    {
      label: 'File',
      items: [
        { id: '0.0', label: 'Open', keys: 'Ctrl+O', enabled: true },
        { separator: true },
        { id: '0.3', label: 'Quit', keys: 'Ctrl+Q', enabled: false },
      ],
    },
  ])
  expect(itemAt(menu, '0.3')?.label).toBe('Quit')
  for (const wrong of ['', '9.9', 'constructor', undefined]) expect(itemAt(menu, wrong)).toBeNull()
  expect(readMenu(null)).toEqual([])
})

test('keys are written as on the keyboard', () => {
  expect(keysOf('CommandOrControl+Shift+Z')).toBe('Ctrl+Shift+Z')
  expect(keysOf('Shift+CommandOrControl+R')).toBe('Ctrl+Shift+R')
  expect(keysOf('CommandOrControl+Plus')).toBe('Ctrl++')
  expect(keysOf(undefined)).toBe('')
})

test('only macOS keeps system buttons', () => {
  expect(barOptions('win32', true)).toEqual({ backgroundColor: '#201e1a', frame: false })
  expect(barOptions('darwin', false)).toMatchObject({ backgroundColor: '#f8f7f3', titleBarStyle: 'hidden' })
})
