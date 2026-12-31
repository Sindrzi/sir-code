// The window in front on X11, asked of the X server itself: no program such as
// xprop has to be installed. Four small requests over its socket.

import { readFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const pad = (length) => (4 - (length % 4)) % 4

/** ":0", ":1.0", "unix:0" or "host:10.0". */
export function displayOf(value) {
  const [, host = '', number] = /^(?:(.*?)):(\d+)(?:\.\d+)?$/.exec(String(value ?? '')) ?? []
  return number === undefined ? null : { host: host === 'unix' ? '' : host.replace(/^.*\//, ''), number: Number(number) }
}

/** The cookie of this display in an .Xauthority file. */
export function cookieOf(file, number) {
  let any = null
  for (let at = 0; at + 4 <= file.length; ) {
    at += 2
    const parts = []
    for (let n = 0; n < 4; n++) {
      if (at + 2 > file.length) return any
      const length = file.readUInt16BE(at)
      parts.push(file.subarray(at + 2, at + 2 + length))
      at += 2 + length
    }
    const [, display, name, data] = parts
    if (name.toString() !== 'MIT-MAGIC-COOKIE-1') continue
    if (display.toString() === String(number)) return data
    if (!display.length) any ??= data
  }
  return any
}

/** Reads exactly as much as is asked for. */
function stream(socket) {
  let kept = Buffer.alloc(0)
  let wanted = null
  let ended = null
  const give = () => {
    if (!wanted) return
    if (kept.length >= wanted.length) {
      const { length, resolve } = wanted
      wanted = null
      const part = kept.subarray(0, length)
      kept = kept.subarray(length)
      resolve(part)
    } else if (ended) wanted.reject(ended)
  }
  socket.on('data', (chunk) => {
    kept = Buffer.concat([kept, chunk])
    give()
  })
  for (const event of ['error', 'close']) {
    socket.on(event, (error) => {
      ended ??= error instanceof Error ? error : new Error('The connection ended.')
      give()
    })
  }
  return (length) =>
    new Promise((resolve, reject) => {
      wanted = { length, resolve, reject }
      give()
    })
}

const opened = (options) =>
  new Promise((resolve, reject) => {
    const socket = net.connect(options)
    socket.once('connect', () => resolve(socket))
    socket.once('error', reject)
  })

/** `{ id, title, process, pid }` of the active window, or null when the desktop names none. */
export async function activeX11Window(env = process.env, timeoutMs = 3_000) {
  const display = displayOf(env.DISPLAY)
  if (!display) return null
  const file = await readFile(env.XAUTHORITY || path.join(env.HOME || os.homedir(), '.Xauthority')).catch(() => Buffer.alloc(0))
  const cookie = cookieOf(file, display.number) ?? Buffer.alloc(0)
  const local = `/tmp/.X11-unix/X${display.number}`
  const socket = display.host ? await opened({ host: display.host, port: 6000 + display.number }) : await opened({ path: local }).catch(() => opened({ path: `\0${local}` }))
  const timer = setTimeout(() => socket.destroy(new Error('The X server does not answer.')), timeoutMs)
  try {
    const read = stream(socket)
    const name = Buffer.from(cookie.length ? 'MIT-MAGIC-COOKIE-1' : '')
    const hello = Buffer.alloc(12)
    hello.write('l')
    hello.writeUInt16LE(11, 2)
    hello.writeUInt16LE(name.length, 6)
    hello.writeUInt16LE(cookie.length, 8)
    socket.write(Buffer.concat([hello, name, Buffer.alloc(pad(name.length)), cookie, Buffer.alloc(pad(cookie.length))]))
    const head = await read(8)
    const setup = await read(head.readUInt16LE(6) * 4)
    if (head[0] !== 1) throw new Error('The X server refused the connection.')
    // The first screen stands behind the vendor's name and the picture formats.
    const vendor = setup.readUInt16LE(16)
    const root = setup.readUInt32LE(32 + vendor + pad(vendor) + setup[21] * 8)

    const ask = async (request) => {
      socket.write(request)
      for (;;) {
        const answer = await read(32)
        if (answer[0] === 0) return null
        // Anything but an answer is an event.
        if (answer[0] === 1) return { answer, rest: await read(answer.readUInt32LE(4) * 4) }
      }
    }
    const atom = async (word) => {
      const request = Buffer.alloc(8 + word.length + pad(word.length))
      request[0] = 16
      request.writeUInt16LE(request.length / 4, 2)
      request.writeUInt16LE(word.length, 4)
      request.write(word, 8)
      return (await ask(request))?.answer.readUInt32LE(8) ?? 0
    }
    const property = async (window, word) => {
      const request = Buffer.alloc(24)
      request[0] = 20
      request.writeUInt16LE(6, 2)
      request.writeUInt32LE(window, 4)
      request.writeUInt32LE(await atom(word), 8)
      request.writeUInt32LE(1_024, 20)
      const found = await ask(request)
      return found ? found.rest.subarray(0, (found.answer.readUInt32LE(16) * found.answer[1]) / 8) : Buffer.alloc(0)
    }

    const active = await property(root, '_NET_ACTIVE_WINDOW')
    const id = active.length >= 4 ? active.readUInt32LE(0) : 0
    if (!id) return null
    const title = (await property(id, '_NET_WM_NAME')).toString('utf8') || (await property(id, 'WM_NAME')).toString('latin1')
    const pid = await property(id, '_NET_WM_PID')
    // Two names, each ended by a zero; the second is the application's.
    const [first = '', second = ''] = (await property(id, 'WM_CLASS')).toString('latin1').split('\0')
    return { id, title, process: second || first, pid: pid.length >= 4 ? pid.readUInt32LE(0) : 0 }
  } finally {
    clearTimeout(timer)
    socket.destroy()
  }
}
