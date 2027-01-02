// One account: its devices and its chats. The chats come sealed by the app
// (electron/sync/seal.mjs). The key for that is the account's and is kept here,
// so that every device gets it at its sign-in: this service could read them,
// which the app says where an account is made.
//
// GET    /v1/account                  who it is, its devices and its room
// DELETE /v1/account                  everything of it
// DELETE /v1/account/devices/<id>     signs a device out; `here` is the one that asks
// GET    /v1/chats                    [{name, etag}]; 304 when nothing changed
// GET    /v1/chats/<name>
// PUT    /v1/chats/<name>             with If-Match or If-None-Match: *

import { DurableObject } from 'cloudflare:workers'

import type { CloudEnv } from './brain'
import { dailyIn } from './daily'
import { secret, sha256 } from './providers'

const MB = 1024 * 1024
export const MAX_CHAT = 25 * MB
export const MAX_CHATS = 100 * MB
/** A row takes 2 MB with everything in it. */
const PIECE = 1.5 * MB
const MAX_DEVICES = 20
const MAX_ITEMS = 5_000
/** The free plan writes 100,000 rows a day for everyone together. */
const WRITES_A_DAY = 3_000

/** `<account>.<device>.<secret>` */
export const TOKEN = /^([0-9a-f]{32})\.([\w-]{11})\.([\w-]{43})$/
const NAME = /^[0-9a-f]{40}$/

export const say = (status: number, error: string, message: string) => Response.json({ error, message }, { status })
export const signedOut = () => say(401, 'signed-out', 'This device is signed out.')
/** Whose request it is, as it says itself: its secret has still to be checked. */
export function tokenOf(request: Request): { account: string; device: string; own: string } | null {
  const [, account, device, own] = TOKEN.exec((request.headers.get('authorization') ?? '').replace(/^Bearer /, '')) ?? []
  return account && device && own ? { account, device, own } : null
}

export class Account extends DurableObject<CloudEnv> {
  private readonly sql = this.ctx.storage.sql

  /** An account that nobody made takes no room, whatever name is asked for. */
  private get exists() {
    return this.sql.exec(`SELECT 1 FROM sqlite_master WHERE name = 'devices'`).toArray().length > 0
  }

  /** Lets a device in, and makes the account with the first one. Only the desk calls this. */
  async enter({ account, way, email, name, device }: { account: string; way: string; email: string; name: string; device: string }) {
    const now = Date.now()
    this.sql.exec(`CREATE TABLE IF NOT EXISTS account (one INTEGER PRIMARY KEY CHECK (one = 1), id TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL, chat_key TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, secret TEXT NOT NULL, name TEXT NOT NULL, way TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL) WITHOUT ROWID`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chats (name TEXT PRIMARY KEY, version INTEGER NOT NULL, bytes INTEGER NOT NULL) WITHOUT ROWID`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chat_pieces (name TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (name, part)) WITHOUT ROWID`)
    this.sql.exec(`INSERT INTO account (one, id, email, name, chat_key, created_at) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(one) DO UPDATE SET email = CASE WHEN excluded.email = '' THEN email ELSE excluded.email END, name = CASE WHEN name = '' THEN excluded.name ELSE name END`, account, email, name, secret(), now)
    const [id, own] = [secret(8), secret()]
    this.sql.exec(`INSERT INTO devices (id, secret, name, way, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?)`, id, await sha256(own), device, way, now, now)
    // The one not seen for longest makes room.
    this.sql.exec(`DELETE FROM devices WHERE id NOT IN (SELECT id FROM devices ORDER BY seen_at DESC, created_at DESC LIMIT ?)`, MAX_DEVICES)
    const row = this.row()
    return { token: `${account}.${id}.${own}`, key: row.chat_key, account: { id: row.id, email: row.email, name: row.name } }
  }

  private row() {
    return this.sql.exec<{ id: string; email: string; name: string; chat_key: string; version: number }>(`SELECT id, email, name, chat_key, version FROM account`).one()
  }

  override async fetch(request: Request): Promise<Response> {
    const { device, own } = tokenOf(request) ?? { device: '', own: '' }
    if (!(await this.knows(device, own))) return signedOut()

    const [, , what, name, id] = new URL(request.url).pathname.split('/')
    const asked = `${request.method} ${what}${name ? '/…' : ''}`
    if (asked === 'GET account') return this.about(device)
    if (asked === 'DELETE account') return this.remove()
    if (asked === 'DELETE account/…' && name === 'devices' && id) {
      const gone = id === 'here' ? device : id
      this.sql.exec(`DELETE FROM devices WHERE id = ?`, gone)
      await this.brain().leave(gone)
      return Response.json({ ok: true })
    }
    if (what === 'chats') return this.chats(request)
    return say(404, 'not_found', 'There is nothing here.')
  }

  /** What is asked of the chats. The account's own agent in the cloud asks it too, without a token. */
  async chats(request: Request): Promise<Response> {
    const [, , , name] = new URL(request.url).pathname.split('/')
    if (!name && request.method === 'GET') return this.list(request.headers.get('if-none-match'))
    if (NAME.test(name ?? '')) {
      if (request.method === 'GET') return this.chat(name!)
      if (request.method === 'PUT') return this.put(name!, request)
    }
    return say(404, 'not_found', 'There is nothing here.')
  }

  /** Whether this is a device of the account. */
  async knows(device: string, own: string): Promise<boolean> {
    const hash = await sha256(own)
    const here = this.exists && this.sql.exec<{ seen_at: number }>(`SELECT seen_at FROM devices WHERE id = ? AND secret = ?`, device, hash).toArray()[0]
    if (!here) return false
    if (Date.now() - here.seen_at > 60 * 60_000) this.sql.exec(`UPDATE devices SET seen_at = ? WHERE id = ?`, Date.now(), device)
    return true
  }

  private brain() {
    return this.env.BRAIN.get(this.env.BRAIN.idFromName(this.row().id))
  }

  /** For the account's agent in the cloud, which keeps its chats the same as these. */
  async chatKey(): Promise<string> {
    return this.row().chat_key
  }

  private used() {
    return this.sql.exec<{ bytes: number; n: number }>(`SELECT COALESCE(SUM(bytes), 0) AS bytes, COUNT(*) AS n FROM chats`).one()
  }

  private about(device: string): Response {
    const { id, email, name } = this.row()
    const devices = this.sql.exec<{ id: string; name: string; way: string; created_at: number; seen_at: number }>(`SELECT id, name, way, created_at, seen_at FROM devices ORDER BY seen_at DESC`).toArray()
    return Response.json({ id, email, name, used: this.used().bytes, room: MAX_CHATS, devices: devices.map((row) => ({ id: row.id, name: row.name, way: row.way, since: row.created_at, seen: row.seen_at, here: row.id === device })) })
  }

  private async remove(): Promise<Response> {
    // The desk first: if it fails, the token still works and the person can try again.
    await this.env.DESK.get(this.env.DESK.idFromName('desk')).forget(this.row().id)
    await this.brain().clear()
    await this.ctx.storage.deleteAll()
    return Response.json({ ok: true })
  }

  /** Every device asks for it all the time, so an answer without news must cost next to nothing. */
  private list(known: string | null): Response {
    const etag = `"${this.row().version}"`
    if (known === etag) return new Response(null, { status: 304, headers: { etag } })
    const items = this.sql.exec<{ name: string; version: number }>(`SELECT name, version FROM chats`).toArray()
    return Response.json({ items: items.map((row) => ({ name: row.name, etag: `"${row.version}"` })) }, { headers: { etag } })
  }

  private chat(name: string): Response {
    const [row] = this.sql.exec<{ version: number; bytes: number }>(`SELECT version, bytes FROM chats WHERE name = ?`, name).toArray()
    if (!row) return say(404, 'not_found', 'This chat is not here.')
    const whole = new Uint8Array(row.bytes)
    let at = 0
    for (const { data } of this.sql.exec<{ data: ArrayBuffer }>(`SELECT data FROM chat_pieces WHERE name = ? ORDER BY part`, name)) {
      whole.set(new Uint8Array(data), at)
      at += data.byteLength
    }
    return new Response(whole, { headers: { etag: `"${row.version}"`, 'content-type': 'application/octet-stream' } })
  }

  private async put(name: string, request: Request): Promise<Response> {
    const over = request.headers.get('if-match')
    if (!over && request.headers.get('if-none-match') !== '*') return say(428, 'condition', 'Say what this replaces.')
    const body = await wholeBody(request, MAX_CHAT)
    if (!body) return say(413, 'too_large', `This chat is too large for the cloud: it takes up to ${MAX_CHAT / MB} MB a chat.`)
    // From here on nothing waits, so no other request comes between.
    const now = this.sql.exec<{ version: number; bytes: number }>(`SELECT version, bytes FROM chats WHERE name = ?`, name).toArray()[0]
    if ((now ? `"${now.version}"` : null) !== over) return say(412, 'changed', 'Another device changed this chat.')
    const { bytes, n } = this.used()
    if (bytes - (now?.bytes ?? 0) + body.length > MAX_CHATS) return say(507, 'full', `Your ${MAX_CHATS / MB} MB in the cloud are full. Delete chats you no longer need.`)
    if (!now && n >= MAX_ITEMS) return say(507, 'full', `An account takes up to ${MAX_ITEMS} chats.`)
    if (!dailyIn(this.ctx.storage).take('writes', WRITES_A_DAY)) return say(429, 'later', 'This account has saved very much today. It goes on tomorrow.')
    const version = this.ctx.storage.transactionSync(() => {
      const next = this.sql.exec<{ version: number }>(`UPDATE account SET version = version + 1 RETURNING version`).one().version
      this.sql.exec(`DELETE FROM chat_pieces WHERE name = ?`, name)
      for (let part = 0; part * PIECE < body.length; part++) this.sql.exec(`INSERT INTO chat_pieces (name, part, data) VALUES (?, ?, ?)`, name, part, body.slice(part * PIECE, (part + 1) * PIECE).buffer)
      this.sql.exec(`INSERT INTO chats (name, version, bytes) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET version = excluded.version, bytes = excluded.bytes`, name, next, body.length)
      return next
    })
    return Response.json({ etag: `"${version}"` })
  }
}

/** The body, or null when it is larger. */
async function wholeBody(request: Request, most: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length') ?? 0) > most) return null
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.length
    if (size > most) return null
    parts.push(part)
  }
  const whole = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}
