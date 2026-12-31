// A screenshot on Wayland, where no app may look at another one's window. The
// desktop takes it (org.freedesktop.portal.Screenshot): of the active window
// where it can do that by itself, otherwise the person picks the window in its
// own dialog. Speaks just enough D-Bus for that, so nothing has to be installed.

import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BUS = 'org.freedesktop.DBus'
const PORTAL = 'org.freedesktop.portal.Desktop'
const PORTAL_PATH = '/org/freedesktop/portal/desktop'
const SHOT = 'org.freedesktop.portal.Screenshot'
const REQUEST = 'org.freedesktop.portal.Request'

const ALIGN = { y: 1, g: 1, v: 1, n: 2, q: 2, b: 4, i: 4, u: 4, s: 4, o: 4, a: 4, x: 8, t: 8, d: 8, '(': 8, '{': 8 }

/** The first whole type of a signature. */
function firstType(signature, from = 0) {
  if (signature[from] === 'a') return `a${firstType(signature, from + 1)}`
  if (signature[from] !== '(' && signature[from] !== '{') return signature[from]
  let depth = 0
  for (let at = from; at < signature.length; at++) {
    if ('({'.includes(signature[at])) depth++
    else if (')}'.includes(signature[at]) && --depth === 0) return signature.slice(from, at + 1)
  }
  throw new Error('A broken D-Bus signature.')
}
const typesOf = (signature) => {
  const types = []
  for (let at = 0; at < signature.length; at += types.at(-1).length) types.push(firstType(signature, at))
  return types
}

/** Values as D-Bus writes them. A variant is `[type, value]`, a dictionary its entries. */
export function encode(signature, values) {
  const bytes = []
  const align = (to) => {
    while (bytes.length % to) bytes.push(0)
  }
  const u32 = (value) => bytes.push(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24)
  const put = (type, value) => {
    align(ALIGN[type[0]])
    if (type === 'y') bytes.push(value)
    else if (type === 'u') u32(value)
    else if (type === 'b') u32(value ? 1 : 0)
    else if (type === 's' || type === 'o' || type === 'g') {
      const text = Buffer.from(value)
      if (type === 'g') bytes.push(text.length)
      else u32(text.length)
      bytes.push(...text, 0)
    } else if (type === 'v') {
      put('g', value[0])
      put(value[0], value[1])
    } else if (type[0] === 'a') {
      const at = bytes.length
      u32(0)
      align(ALIGN[type[1]])
      const start = bytes.length
      for (const item of value) put(type.slice(1), item)
      const length = Buffer.alloc(4)
      length.writeUInt32LE(bytes.length - start)
      bytes.splice(at, 4, ...length)
    } else typesOf(type.slice(1, -1)).forEach((inner, n) => put(inner, value[n]))
  }
  typesOf(signature).forEach((type, n) => put(type, values[n]))
  return Buffer.from(bytes)
}

export function decode(signature, data, from = 0) {
  let at = from
  const get = (type) => {
    const to = ALIGN[type[0]]
    at += (to - (at % to)) % to
    const step = (size) => (at += size) - size
    switch (type[0]) {
      case 'y': return data[step(1)]
      case 'n': return data.readInt16LE(step(2))
      case 'q': return data.readUInt16LE(step(2))
      case 'b': return data.readUInt32LE(step(4)) === 1
      case 'i': return data.readInt32LE(step(4))
      case 'u': return data.readUInt32LE(step(4))
      case 'x': return data.readBigInt64LE(step(8))
      case 't': return data.readBigUInt64LE(step(8))
      case 'd': return data.readDoubleLE(step(8))
      case 'g': {
        const length = data[step(1)]
        return data.toString('utf8', at, step(length + 1) + length)
      }
      case 's':
      case 'o': {
        const length = data.readUInt32LE(step(4))
        return data.toString('utf8', at, step(length + 1) + length)
      }
      case 'v': return get(get('g'))
      case 'a': {
        const length = data.readUInt32LE(step(4))
        const inner = ALIGN[type[1]]
        at += (inner - (at % inner)) % inner
        const end = at + length
        if (end > data.length) throw new Error('A broken D-Bus message.')
        const items = []
        while (at < end) items.push(get(type.slice(1)))
        return items
      }
      default: return typesOf(type.slice(1, -1)).map(get)
    }
  }
  return typesOf(signature).map(get)
}

/** How to reach the person's own bus. */
export function busAddress(env = process.env) {
  for (const address of String(env.DBUS_SESSION_BUS_ADDRESS ?? '').split(';')) {
    const [, kind, value] = /^unix:(?:.*,)?(path|abstract)=([^,]+)/.exec(address) ?? []
    if (value) return `${kind === 'abstract' ? '\0' : ''}${decodeURIComponent(value)}`
  }
  return env.XDG_RUNTIME_DIR ? path.join(env.XDG_RUNTIME_DIR, 'bus') : null
}

async function openBus(address) {
  const socket = net.connect({ path: address })
  const calls = new Map()
  const listeners = new Set()
  let failed = null
  let serial = 0
  let buffer = Buffer.alloc(0)
  let line = null
  let ready = false
  const fail = (error) => {
    failed ??= error instanceof Error ? error : new Error('The connection to the desktop ended.')
    line?.reject(failed)
    for (const { reject } of calls.values()) reject(failed)
    calls.clear()
    for (const listener of listeners) listener(null)
    socket.destroy()
  }
  const take = () => {
    if (!ready) {
      const end = buffer.indexOf('\r\n')
      if (end < 0 || !line) return
      const text = buffer.toString('latin1', 0, end)
      buffer = buffer.subarray(end + 2)
      line.resolve(text)
      line = null
      return
    }
    while (buffer.length >= 16) {
      if (buffer[0] !== 0x6c) throw new Error('The desktop speaks another byte order.')
      const fieldBytes = buffer.readUInt32LE(12)
      const bodyAt = Math.ceil((16 + fieldBytes) / 8) * 8
      const end = bodyAt + buffer.readUInt32LE(4)
      if (buffer.length < end) return
      const message = buffer.subarray(0, end)
      buffer = buffer.subarray(end)
      const fields = new Map(decode('a(yv)', message, 12)[0])
      const body = fields.has(8) ? decode(fields.get(8), message.subarray(bodyAt)) : []
      const type = message[1]
      if (type === 4) for (const listener of listeners) listener({ path: fields.get(1), interface: fields.get(2), member: fields.get(3), body })
      else if (type === 2 || type === 3) {
        const call = calls.get(fields.get(5))
        calls.delete(fields.get(5))
        if (type === 2) call?.resolve(body)
        else call?.reject(Object.assign(new Error(typeof body[0] === 'string' ? body[0] : 'The desktop refused.'), { name: fields.get(4) }))
      }
    }
  }
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    try {
      take()
    } catch (error) {
      fail(error)
    }
  })
  socket.on('error', fail)
  socket.on('close', fail)
  const answer = new Promise((resolve, reject) => (line = { resolve, reject }))
  socket.write(`\0AUTH EXTERNAL ${Buffer.from(String(process.getuid?.() ?? 0)).toString('hex')}\r\n`)
  if (!(await answer).startsWith('OK')) {
    socket.destroy()
    throw new Error('The desktop refused the connection.')
  }
  ready = true
  socket.write('BEGIN\r\n')
  const call = (destination, object, owner, member, signature = '', values = []) =>
    new Promise((resolve, reject) => {
      if (failed) return reject(failed)
      const body = signature ? encode(signature, values) : Buffer.alloc(0)
      const fields = [
        [1, ['o', object]],
        [2, ['s', owner]],
        [3, ['s', member]],
        [6, ['s', destination]],
        ...(signature ? [[8, ['g', signature]]] : []),
      ]
      calls.set(++serial, { resolve, reject })
      const head = encode('yyyyuua(yv)', [0x6c, 1, 0, 1, body.length, serial, fields])
      socket.write(Buffer.concat([head, Buffer.alloc((8 - (head.length % 8)) % 8), body]))
    })
  const [name] = await call(BUS, '/org/freedesktop/DBus', BUS, 'Hello')
  return { name, call, listen: (listener) => (listeners.add(listener), () => listeners.delete(listener)), close: () => socket.destroy() }
}

const [WINDOW, ACTIVE] = [2, 8]

/**
 * The picture the desktop took, as `{ png, picked }`; null when the person
 * closed the dialog. `picked`: they chose what is on it.
 */
export async function portalShot({ env = process.env, timeoutMs = 120_000 } = {}) {
  const address = busAddress(env)
  if (!address) throw new Error('This desktop has no service for screenshots.')
  const bus = await openBus(address)
  let timer
  try {
    const targets = await bus.call(PORTAL, PORTAL_PATH, 'org.freedesktop.DBus.Properties', 'Get', 'ss', [SHOT, 'AvailableTargets']).then(
      ([value]) => (typeof value === 'number' ? value : 0),
      (error) => {
        if (/ServiceUnknown|NameHasNoOwner/.test(error.name)) throw new Error('This desktop has no service for screenshots (xdg-desktop-portal).')
        // An older portal, which does not name them.
        return 0
      },
    )
    const target = targets & ACTIVE ? ACTIVE : targets & WINDOW ? WINDOW : 0
    const token = `sircode_${randomBytes(8).toString('hex')}`
    const own = `${PORTAL_PATH}/request/${bus.name.slice(1).replaceAll('.', '_')}/${token}`
    // The answer may come before the call returns, so listening starts first. An old portal names the request itself.
    const heard = new Map()
    let wanted = null
    let answered
    const answer = new Promise((resolve, reject) => {
      const settle = () => {
        const body = wanted && (heard.get(wanted) ?? heard.get(own))
        if (body) resolve(body)
      }
      bus.listen((signal) => {
        if (!signal) return reject(new Error('The connection to the desktop ended.'))
        if (signal.interface !== REQUEST || signal.member !== 'Response') return
        heard.set(signal.path, signal.body)
        settle()
      })
      timer = setTimeout(() => reject(new Error('The desktop did not answer.')), timeoutMs)
      answered = (request) => {
        wanted = request
        settle()
      }
    })
    answer.catch(() => {})
    await bus.call(BUS, '/org/freedesktop/DBus', BUS, 'AddMatch', 's', [`type='signal',sender='${PORTAL}',interface='${REQUEST}',member='Response'`])
    const options = [
      ['handle_token', ['s', token]],
      ['interactive', ['b', target !== ACTIVE]],
      ...(target ? [['target', ['u', target]]] : []),
    ]
    const [request] = await bus.call(PORTAL, PORTAL_PATH, SHOT, 'Screenshot', 'sa{sv}', ['', options])
    answered(request)
    const [code, results] = await answer
    if (code === 1) return null
    const uri = new Map(results ?? []).get('uri')
    if (code !== 0 || typeof uri !== 'string' || !uri.startsWith('file:')) throw new Error('The desktop could not take the screenshot.')
    const file = fileURLToPath(uri)
    const png = await readFile(file)
    // One in a folder for passing files on was made for this only; one among the person's pictures stays.
    if ([os.tmpdir(), '/tmp', env.XDG_RUNTIME_DIR].some((folder) => folder && file.startsWith(`${folder}/`))) await rm(file, { force: true }).catch(() => {})
    return { png, picked: target !== ACTIVE }
  } finally {
    clearTimeout(timer)
    bus.close()
  }
}
