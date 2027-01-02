import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// @ts-expect-error plain ESM module of the desktop app
import { isWayland } from '../electron/activeWindow.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { captureFront } from '../electron/frontWindow.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { busAddress, decode, encode, portalShot } from '../electron/portalShot.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { createShotShortcut } from '../electron/shotShortcut.mjs'
// @ts-expect-error plain ESM module of the desktop app
import { cookieOf, displayOf } from '../electron/x11.mjs'
import { type PressedKey, shortcutKeys, shortcutOf } from '../src/shared/accelerator'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sircode-shot-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** The system's shortcuts: who holds which. */
function system(others: string[] = []) {
  const held = new Map<string, () => void>()
  return {
    held,
    register: (key: string, act: () => void) => !others.includes(key) && !held.has(key) && Boolean(held.set(key, act)),
    unregister: (key: string) => void held.delete(key),
  }
}
const make = (globalShortcut: ReturnType<typeof system>, more: object = {}) => {
  const said: string[] = []
  const shot = createShotShortcut({ file: path.join(dir, 'screenshot.json'), globalShortcut, take: () => said.push('take'), pressed: () => said.push('pressed'), platform: 'linux', log: () => {}, ...more })
  shot.start()
  return { shot, said }
}

test('the shortcut can be changed, turned off and put back, and is kept', () => {
  const keys = system()
  const { shot, said } = make(keys)
  keys.held.get('Alt+P')!()
  shot.save('Control+Shift+F9')
  expect([...keys.held.keys()]).toEqual(['Control+Shift+F9'])
  keys.held.get('Control+Shift+F9')!()
  expect(said).toEqual(['take', 'take'])

  const again = system()
  const next = make(again)
  expect([...again.held.keys()]).toEqual(['Control+Shift+F9'])
  next.shot.save(null)
  expect(again.held.size).toBe(0)
  expect(make(system()).shot.state().shortcut).toBeNull()
  next.shot.save('default')
  expect([...again.held.keys()]).toEqual(['Alt+P'])
})

test('a shortcut of another program is refused and the old one stays', () => {
  const keys = system(['Alt+S'])
  const { shot } = make(keys)
  shot.save('Alt+S')
  expect(shot.state()).toMatchObject({ shortcut: 'Alt+P', refused: 'Alt+S', taken: false })
  expect([...keys.held.keys()]).toEqual(['Alt+P'])

  const taken = make(system(['Alt+P'])).shot
  expect(taken.state().taken).toBe(true)
  taken.save('Alt+X')
  expect(taken.state()).toMatchObject({ shortcut: 'Alt+X', refused: null, taken: false })
})

test('while a new one is recorded the present one takes no screenshot', () => {
  const keys = system()
  let time = 0
  const { shot, said } = make(keys, { now: () => time })
  shot.recording(true)
  keys.held.get('Alt+P')!()
  time = 61_000
  keys.held.get('Alt+P')!()
  shot.recording(true)
  shot.recording(false)
  keys.held.get('Alt+P')!()
  expect(said).toEqual(['pressed', 'take', 'take'])
})

test('a broken file and a made-up shortcut change nothing', () => {
  for (const text of ['broken', '{"shortcut":"Alt+P; rm"}', '{"shortcut":5}']) {
    writeFileSync(path.join(dir, 'screenshot.json'), text)
    expect(make(system()).shot.state().shortcut).toBe('Alt+P')
  }
  expect(() => make(system()).shot.save('Alt+Nothing')).toThrow('not a shortcut')
  expect(make(system(), { platform: 'darwin' }).shot.state().shortcut).toBe('Control+Alt+P')
})

const key = (name: string, keyCode: number, more: Partial<PressedKey> = {}): PressedKey => ({ key: name, code: '', keyCode, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...more })

test('pressed keys become a shortcut', () => {
  // Option + P types this letter on a Mac.
  expect(shortcutOf(key('π', 80, { altKey: true, ctrlKey: true }), true)).toEqual({ shortcut: 'Control+Alt+P' })
  expect(shortcutOf(key('!', 49, { shiftKey: true, metaKey: true }), true)).toEqual({ shortcut: 'Shift+Command+1' })
  expect(shortcutOf(key('PrintScreen', 44), false)).toEqual({ shortcut: 'PrintScreen' })
  expect(shortcutOf(key('Alt', 18, { altKey: true }), false)).toBeNull()
  for (const [event, mac] of [[key('p', 80), false], [key('P', 80, { shiftKey: true }), false], [key('c', 67, { ctrlKey: true }), false], [key('v', 86, { metaKey: true }), true], [key('Dead', 0, { altKey: true }), false]] as const) expect(shortcutOf(event, mac)).toHaveProperty('problem')
  // Everything that can be recorded can be saved.
  const { shot } = make(system())
  for (const code of [186, 187, 188, 189, 190, 191, 192, 219, 220, 221, 222, 48, 90]) {
    const found = shortcutOf(key('x', code, { altKey: true, metaKey: true }), false)
    shot.save((found as { shortcut: string }).shortcut)
    expect(shot.state().shortcut).toBe((found as { shortcut: string }).shortcut)
  }
  expect(shortcutKeys('Control+Alt+P', true)).toEqual(['Control', 'Option', 'P'])
  expect(shortcutKeys('Control+Alt+P', false)).toEqual(['Ctrl', 'Alt', 'P'])
})

test('the display, its cookie and the kind of session are read from the environment', () => {
  expect([displayOf(':0'), displayOf('unix:1.0'), displayOf('far:10.0'), displayOf(undefined)]).toEqual([{ host: '', number: 0 }, { host: '', number: 1 }, { host: 'far', number: 10 }, null])
  const entry = (...parts: string[]) => Buffer.concat([Buffer.from([1, 0]), ...parts.flatMap((part) => [Buffer.from([0, part.length]), Buffer.from(part)])])
  const file = Buffer.concat([entry('pc', '0', 'MIT-MAGIC-COOKIE-1', 'zero'), entry('pc', '1', 'MIT-MAGIC-COOKIE-1', 'one')])
  expect(cookieOf(file, 1)?.toString()).toBe('one')
  expect(cookieOf(file, 2)).toBeNull()
  expect(cookieOf(file.subarray(0, 9), 1)).toBeNull()
  expect(isWayland({ XDG_SESSION_TYPE: 'wayland' }, 'linux')).toBe(true)
  expect(isWayland({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux')).toBe(true)
  expect(isWayland({ XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'x' }, 'linux')).toBe(false)
  expect(isWayland({ XDG_SESSION_TYPE: 'wayland' }, 'darwin')).toBe(false)
  expect(busAddress({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1/bus,guid=1' })).toBe('/run/user/1/bus')
  expect(busAddress({ XDG_RUNTIME_DIR: '/run/user/1' })).toBe('/run/user/1/bus')
})

/** A bus with only the screenshot service of a desktop behind it. */
async function desktop({ targets, code = 0 }: { targets: number | null; code?: number }) {
  const picture = path.join(dir, 'shot 1.png')
  writeFileSync(picture, 'PNG')
  const asked: Record<string, unknown>[] = []
  const file = path.join(dir, 'bus')
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0)
    let ready = false
    const say = (type: number, fields: unknown[], signature = '', values: unknown[] = []) => {
      const body = signature ? encode(signature, values) : Buffer.alloc(0)
      const head = encode('yyyyuua(yv)', [0x6c, type, 0, 1, body.length, 1, [...fields, ...(signature ? [[8, ['g', signature]]] : [])]])
      socket.write(Buffer.concat([head, Buffer.alloc((8 - (head.length % 8)) % 8), body]))
    }
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (!ready) {
        const text = buffer.toString('latin1')
        if (text.startsWith('\0AUTH') && !text.includes('BEGIN')) return void socket.write('OK 1234\r\n')
        ready = true
        buffer = buffer.subarray(text.indexOf('BEGIN\r\n') + 7)
      }
      while (buffer.length >= 16) {
        const bodyAt = Math.ceil((16 + buffer.readUInt32LE(12)) / 8) * 8
        const end = bodyAt + buffer.readUInt32LE(4)
        if (buffer.length < end) return
        const message = buffer.subarray(0, end)
        buffer = buffer.subarray(end)
        const fields = new Map<number, string>(decode('a(yv)', message, 12)[0])
        const serial = [5, ['u', message.readUInt32LE(8)]]
        const member = fields.get(3)
        if (member === 'Hello') say(2, [serial], 's', [':1.7'])
        else if (member === 'Get') targets === null ? say(3, [serial, [4, ['s', 'org.freedesktop.DBus.Error.InvalidArgs']]], 's', ['No such property']) : say(2, [serial], 'v', [['u', targets]])
        else if (member === 'Screenshot') {
          const options = Object.fromEntries(decode('sa{sv}', message.subarray(bodyAt))[1])
          asked.push(options)
          const request = `/org/freedesktop/portal/desktop/request/1_7/${options.handle_token}`
          // The answer may well come first.
          say(4, [[1, ['o', request]], [2, ['s', 'org.freedesktop.portal.Request']], [3, ['s', 'Response']]], 'ua{sv}', [code, code ? [] : [['uri', ['s', pathToFileURL(picture).href]]]])
          say(2, [serial], 'o', [request])
        } else say(2, [serial])
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(file, resolve))
  const env = { DBUS_SESSION_BUS_ADDRESS: `unix:path=${file}` }
  return { asked, picture, shoot: () => portalShot({ env, timeoutMs: 3_000 }).finally(() => server.close()) }
}

test('on Wayland the desktop takes the active window, or lets the person choose', async () => {
  const able = await desktop({ targets: 15 })
  const shot = await able.shoot()
  expect([shot.png.toString(), shot.picked]).toEqual(['PNG', false])
  expect(able.asked).toMatchObject([{ interactive: false, target: 8 }])
  // It was made for this only.
  expect(existsSync(able.picture)).toBe(false)

  const older = await desktop({ targets: null })
  expect((await older.shoot()).picked).toBe(true)
  expect(older.asked[0]).toMatchObject({ interactive: true })
  expect(older.asked[0]).not.toHaveProperty('target')
})

test('closing the dialog of the desktop is no error, a failure is', async () => {
  expect(await (await desktop({ targets: 7, code: 1 })).shoot()).toBeNull()
  await expect((await desktop({ targets: 7, code: 2 })).shoot()).rejects.toThrow('could not take')
  await expect(portalShot({ env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${dir}/none` } })).rejects.toThrow()
  await expect(portalShot({ env: {} })).rejects.toThrow('no service')
})

test('an empty picture of the right window is taken again, another window never', async () => {
  const source = (empty: boolean) => [{ id: 'window:7:0', name: 'Notes', thumbnail: { isEmpty: () => empty } }]
  const shoot = (pictures: boolean[], id = 7) => captureFront({ active: { id, title: '', process: '' }, look: async () => source(pictures.shift() ?? true), pauseMs: 0 })
  expect(await shoot([true, false])).toMatchObject({ looks: 2, source: { name: 'Notes' } })
  expect((await shoot([true, false])).image).not.toBeNull()
  expect(await shoot([])).toMatchObject({ looks: 4, image: null })
  expect(await shoot([false], 8)).toEqual({ source: null, image: null, looks: 1 })
})
