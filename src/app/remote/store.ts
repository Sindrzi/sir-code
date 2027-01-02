// What the phone keeps: the paired computer, with its keys, and a copy of the
// chats to read while that computer is away. The two never mix: keys live only
// in the platform's key store.

import type { Query, QueryClient } from '@tanstack/react-query'

import { platform } from '../lib/platform'
import { toBase64url } from './bytes'

/** Binary values are base64url. */
export type Saved = {
  v: 1
  relay: string
  id: string
  /** The computer's public key. */
  key: string
  publicKey: string
  secretKey: string
  token: string
  computer: string
  /** The last word on this phone was no. Its chats stay hidden until the computer accepts it again. */
  refused?: true
}

const COMPUTER = 'computer'

/** Where Sir Code works for this phone. */
export type Place = 'phone' | 'cloud' | 'computer'
export const PLACE = 'sircode.place'
export const readPlace = (): Place | null => {
  const kept = localStorage.getItem(PLACE)
  return kept === 'phone' || kept === 'cloud' || kept === 'computer' ? kept : null
}
export const writePlace = (place: Place): void => localStorage.setItem(PLACE, place)

export async function readKey<T>(name: string): Promise<T | null> {
  try {
    return JSON.parse((await platform().keys.get(name)) ?? 'null') as T | null
  } catch {
    return null
  }
}

export async function readComputer(): Promise<Saved | null> {
  const saved = await readKey<Saved>(COMPUTER)
  return saved?.v === 1 && [saved.relay, saved.id, saved.key, saved.publicKey, saved.secretKey, saved.token].every((part) => typeof part === 'string' && part) ? saved : null
}

export const writeComputer = (saved: Saved): Promise<void> => platform().keys.set(COMPUTER, JSON.stringify(saved))
export const forgetComputer = (): Promise<void> => platform().keys.remove(COMPUTER)

/** The phone's account with the service. */
export type CloudSaved = { v: 1; service: string; token: string; account: { id: string; email: string; name: string } }
const ACCOUNT = 'account'
export async function readCloud(): Promise<CloudSaved | null> {
  const saved = await readKey<CloudSaved>(ACCOUNT)
  return saved?.v === 1 && [saved.service, saved.token].every((part) => typeof part === 'string' && part) ? saved : null
}
export const writeCloud = (saved: CloudSaved): Promise<void> => platform().keys.set(ACCOUNT, JSON.stringify(saved))
export const forgetCloud = (): Promise<void> => platform().keys.remove(ACCOUNT)

/** What seals the keys of an agent in this phone. Made with the first one; without it the chats still open, and the keys have to be given again. */
const GUEST = 'guest'
export const isGuest = async (): Promise<boolean> => Boolean(await platform().keys.get(GUEST).catch(() => null))
export async function guestSecret(): Promise<string> {
  // A key store that does not answer now is no reason for another one.
  const kept = await platform().keys.get(GUEST)
  if (kept) return kept
  const made = toBase64url(crypto.getRandomValues(new Uint8Array(32)))
  await platform().keys.set(GUEST, made)
  return made
}
export const forgetGuest = (): Promise<void> => platform().keys.remove(GUEST)

export type Copy = { data: unknown; at: number }
/** A place for the copies: IndexedDB in the app, a Map in tests. */
export type Shelf = {
  all(): Promise<[string, Copy][]>
  put(name: string, copy: Copy): Promise<void>
  remove(name: string): Promise<void>
  clear(): Promise<void>
}

export const CHATS_KEPT = 20
/** The most chats the server lists. */
const LIST_FULL = 200
/** What the app needs to open at all, and the chat list. */
const BASICS = ['me', 'conversations', 'projects', 'models', 'settings']

const nameOf = ({ queryKey: [kind, id, ...rest] }: Pick<Query, 'queryKey'>): string | null => {
  if (rest.length || typeof kind !== 'string') return null
  if (id === undefined) return BASICS.includes(kind) ? kind : null
  return kind === 'conversation' && typeof id === 'string' ? `chat ${id}` : null
}
const isChat = (name: string) => name.startsWith('chat ')
const keyOf = (name: string) => (isChat(name) ? ['conversation', name.slice(5)] : [name])

/** Puts the copies into the query cache as old answers: they show at once and are asked for again. */
export async function loadCopies(client: QueryClient, shelf: Shelf): Promise<void> {
  const copies = await shelf.all().catch(() => [])
  for (const [name, { data }] of copies) client.setQueryData(keyOf(name), data, { updatedAt: 1 })
}

/** Keeps the copies in step with what the screens show. Returns how to stop, once the last write is over. */
export function keepCopies(client: QueryClient, shelf: Shelf, wait = 500): () => Promise<void> {
  const due = new Map<string, Query>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let work = Promise.resolve()

  async function write() {
    const batch = [...due]
    const list = (due.get('conversations')?.state.data as { items?: { id: string }[] } | undefined)?.items
    due.clear()
    for (const [name, query] of batch) {
      if (stopped) return
      if (query.state.data !== undefined) await shelf.put(name, { data: query.state.data, at: Date.now() })
    }
    // A chat deleted anywhere goes from here as well. A full list may have left some out.
    if (list && list.length < LIST_FULL) {
      const known = new Set(list.map(({ id }) => `chat ${id}`))
      for (const [name] of await shelf.all()) if (isChat(name) && !known.has(name) && !due.has(name)) await shelf.remove(name)
    }
    if (!batch.some(([name]) => isChat(name))) return
    const chats = (await shelf.all()).filter(([name]) => isChat(name)).sort((a, b) => b[1].at - a[1].at)
    for (const [name] of chats.slice(CHATS_KEPT)) await shelf.remove(name)
  }

  const stop = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    const name = nameOf(event.query)
    // What loadCopies put in is no news.
    if (!name || event.query.state.dataUpdatedAt <= 1) return
    due.set(name, event.query)
    clearTimeout(timer)
    timer = setTimeout(() => void (work = work.then(write).catch(() => {})), wait)
  })
  return () => {
    stopped = true
    clearTimeout(timer)
    stop()
    return work
  }
}

/** Each place has its own copies: what one may show is not the other's. */
const DATABASES = { computer: 'sircode-phone', cloud: 'sircode-phone-cloud' }
const TABLE = 'copies'

/** Chats that are on this phone anyway need no copy. */
const NO_SHELF: Shelf = { all: async () => [], put: async () => {}, remove: async () => {}, clear: async () => {} }

/** The browser's own database. Without one there are simply no copies. */
export function databaseShelf(place: Place): Shelf {
  if (place === 'phone') return NO_SHELF
  let opening: Promise<IDBDatabase> | null = null
  const open = () =>
    (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASES[place], 1)
      request.onupgradeneeded = () => request.result.createObjectStore(TABLE)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    }))
  const run = async <T>(mode: IDBTransactionMode, act: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const database = await open()
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(TABLE, mode)
      const request = act(transaction.objectStore(TABLE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
    })
  }
  return {
    all: async () => {
      const [names, copies] = await Promise.all([run('readonly', (table) => table.getAllKeys()), run('readonly', (table) => table.getAll() as IDBRequest<Copy[]>)])
      return names.map((name, at) => [String(name), copies[at]])
    },
    put: async (name, copy) => void (await run('readwrite', (table) => table.put(copy, name))),
    remove: async (name) => void (await run('readwrite', (table) => table.delete(name))),
    clear: async () => void (await run('readwrite', (table) => table.clear())),
  }
}
