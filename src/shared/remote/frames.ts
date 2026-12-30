// What travels inside the encrypted channel: one byte of type, four of id (big
// endian), then the payload. Many requests share a connection by their ids.

export type Frame =
  | { type: 'request'; id: number; method: string; path: string; headers: Record<string, string>; body: boolean }
  | { type: 'response'; id: number; status: number; headers: Record<string, string> }
  | { type: 'data'; id: number; bytes: Uint8Array }
  | { type: 'end'; id: number }
  | { type: 'abort'; id: number }
  | { type: 'error'; id: number; message: string }
  | { type: 'control'; id: 0; body: unknown }
  /** So many bytes of this stream's data are done with, and more may come. */
  | { type: 'ack'; id: number; bytes: number }
  | { type: 'ping'; id: 0 }
  | { type: 'pong'; id: 0 }

export const MAX_DATA = 32 * 1024
export const MAX_ID = 0xffffffff
const HEAD = 5
/** The most that fits into one Noise message beside its 16-byte tag. */
const MAX_FRAME = 65_535 - 16

const TYPES = [null, 'request', 'response', 'data', 'end', 'abort', 'error', 'control', 'ack', 'ping', 'pong'] as const
/** These are about the connection, not about one request. */
const WITHOUT_ID = ['control', 'ping', 'pong']
const EMPTY = new Uint8Array(0)

const METHOD = /^[A-Z]+$/
// "//host" and "/\host" would name another computer once made into an address.
const PATH = /^\/(?!\/)[^\\\x00-\x20\x7f]*$/
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/

function check(ok: boolean, what: string): asserts ok {
  // Says which part is wrong, never what was in it.
  if (!ok) throw new Error(`Malformed frame: ${what}`)
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function checkId(type: Frame['type'], id: number) {
  check(Number.isInteger(id) && id <= MAX_ID && (WITHOUT_ID.includes(type) ? id === 0 : id > 0), 'id')
}

function checkedHeaders(value: unknown): Record<string, string> {
  check(isRecord(value), 'headers')
  const headers = new Map<string, string>()
  for (const [name, content] of Object.entries(value)) {
    check(HEADER_NAME.test(name) && typeof content === 'string' && HEADER_VALUE.test(content), 'headers')
    const lower = name.toLowerCase()
    check(!headers.has(lower), 'headers')
    headers.set(lower, content)
  }
  return Object.fromEntries(headers)
}

function checkedRequest(value: unknown) {
  check(isRecord(value), 'request')
  const { method, path, headers, body } = value
  check(typeof method === 'string' && METHOD.test(method), 'method')
  check(typeof path === 'string' && PATH.test(path), 'path')
  check(typeof body === 'boolean', 'body')
  return { method, path, headers: checkedHeaders(headers), body }
}

function checkedResponse(value: unknown) {
  check(isRecord(value), 'response')
  const { status, headers } = value
  // The range a Response accepts.
  check(typeof status === 'number' && Number.isInteger(status) && status >= 200 && status <= 599, 'status')
  return { status, headers: checkedHeaders(headers) }
}

const toBytes = (text: string) => new TextEncoder().encode(text)
/** The built-in errors quote what they were given, and that can be a token. */
function quietly<T>(what: string, step: () => T): T {
  try {
    return step()
  } catch {
    throw new Error(`Malformed frame: ${what}`)
  }
}
const toText = (bytes: Uint8Array) => quietly('text', () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
const toJson = (bytes: Uint8Array): unknown => {
  const text = toText(bytes)
  return quietly('JSON', () => JSON.parse(text))
}

function payloadOf(frame: Frame): Uint8Array {
  switch (frame.type) {
    case 'request':
      return toBytes(JSON.stringify(checkedRequest(frame)))
    case 'response':
      return toBytes(JSON.stringify(checkedResponse(frame)))
    case 'data':
      check(frame.bytes.length <= MAX_DATA, 'too much data')
      return frame.bytes
    case 'error':
      return toBytes(frame.message)
    case 'control': {
      const text = quietly('control', () => JSON.stringify(frame.body) as string | undefined)
      check(text !== undefined, 'control')
      return toBytes(text)
    }
    case 'ack': {
      check(Number.isInteger(frame.bytes) && frame.bytes > 0 && frame.bytes <= 0xffffffff, 'ack')
      const payload = new Uint8Array(4)
      new DataView(payload.buffer).setUint32(0, frame.bytes)
      return payload
    }
    case 'end':
    case 'abort':
    case 'ping':
    case 'pong':
      return EMPTY
  }
}

export function encodeFrame(frame: Frame): Uint8Array {
  const type = TYPES.indexOf(frame.type)
  check(type > 0, 'type')
  checkId(frame.type, frame.id)
  const payload = payloadOf(frame)
  check(HEAD + payload.length <= MAX_FRAME, 'too long')
  const bytes = new Uint8Array(HEAD + payload.length)
  bytes[0] = type
  new DataView(bytes.buffer).setUint32(1, frame.id)
  bytes.set(payload, HEAD)
  return bytes
}

export function decodeFrame(bytes: Uint8Array): Frame {
  check(bytes.length >= HEAD, 'cut short')
  check(bytes.length <= MAX_FRAME, 'too long')
  const type = TYPES[bytes[0]]
  check(Boolean(type), 'type')
  const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1)
  checkId(type!, id)
  const payload = bytes.subarray(HEAD)
  switch (type!) {
    case 'request':
      return { type: 'request', id, ...checkedRequest(toJson(payload)) }
    case 'response':
      return { type: 'response', id, ...checkedResponse(toJson(payload)) }
    case 'data':
      check(payload.length <= MAX_DATA, 'too much data')
      return { type: 'data', id, bytes: payload }
    case 'error':
      return { type: 'error', id, message: toText(payload) }
    case 'control':
      return { type: 'control', id: 0, body: toJson(payload) }
    case 'ack': {
      check(payload.length === 4, 'ack')
      const count = new DataView(payload.buffer, payload.byteOffset).getUint32(0)
      check(count > 0, 'ack')
      return { type: 'ack', id, bytes: count }
    }
    case 'end':
    case 'abort':
      check(payload.length === 0, 'unexpected payload')
      return { type: type as 'end' | 'abort', id }
    case 'ping':
    case 'pong':
      check(payload.length === 0, 'unexpected payload')
      return { type: type as 'ping' | 'pong', id: 0 }
  }
}
