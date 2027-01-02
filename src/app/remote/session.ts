// The phone's one connection, as the screens see it. The connection itself is
// loaded only on a phone; everywhere else these hooks say "nothing here".

import type { QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

import { platform } from '../lib/platform'
import { setTransport } from '../lib/transport'
import type { RemoteConnection } from './connection'
import { PLACE, databaseShelf, forgetCloud, forgetComputer, forgetGuest, keepCopies, loadCopies, writeComputer, type Place, type Saved, type Shelf } from './store'

let connection: RemoteConnection | null = null
let release = () => {}
/** The computer's entry is written by one at a time. */
let writing = Promise.resolve()
let stopKeeping = async () => {}
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of [...listeners]) listener()
}

/** Sends every request of the screens through `next` from now on. `saved` is the computer's entry, null without one. */
export function attach(client: QueryClient, next: RemoteConnection, saved: Saved | null, shelf: Shelf = databaseShelf(saved ? 'computer' : next.transport.kind === 'phone' ? 'phone' : 'cloud')): void {
  release()
  connection?.close()
  connection = next
  setTransport(next.transport)
  void stopKeeping()
  stopKeeping = keepCopies(client, shelf)

  // The next start must know it before anybody answers.
  let refused = Boolean(saved?.refused)
  const remember = () => {
    if (!saved) return
    if (next.state !== 'online' && next.state !== 'refused') return
    if (refused === (next.state === 'refused')) return
    refused = !refused
    const { refused: _, ...rest } = saved
    writing = writing.then(() => writeComputer(refused ? { ...rest, refused } : rest)).catch(() => {})
  }
  let before = next.state
  const unsubscribe = next.subscribe(() => {
    // Whatever was missed meanwhile is asked for again; what waits already is not.
    if (next.state === 'online' && before !== 'online') void client.invalidateQueries({}, { cancelRefetch: false })
    before = next.state
    remember()
    tell()
  })
  const wake = () => next.wake()
  const inactive = platform().onActive((active) => active && wake())
  addEventListener('online', wake)
  release = () => {
    unsubscribe()
    inactive()
    removeEventListener('online', wake)
  }
  tell()
}

/** Shows the kept chats until the computer answers. They would otherwise be thrown away unused. */
export async function openCopies(client: QueryClient, place: Place): Promise<void> {
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, networkMode: 'always', gcTime: Infinity }, mutations: { networkMode: 'always' } })
  await loadCopies(client, databaseShelf(place))
}

/** Takes the computer, the account, or the guest's own chats and keys, and everything read from there off this phone. Only the theme and the other place stay. False when something is left. */
export async function forgetEverything(place: Place): Promise<boolean> {
  release()
  if (place === 'phone') {
    // While its chats are there, the secret of their keys stays too.
    const emptied = connection?.transport.kind === 'phone' && (await connection.forget!().then(() => true, () => false))
    if (!emptied) return false
  }
  connection?.close()
  await stopKeeping()
  await writing
  const done = await Promise.allSettled([place === 'computer' ? forgetComputer() : place === 'cloud' ? forgetCloud() : forgetGuest(), databaseShelf(place).clear()])
  for (const name of Object.keys(localStorage)) if (name !== 'sircode.theme' && name !== PLACE) localStorage.removeItem(name)
  sessionStorage.clear()
  return done.every(({ status }) => status === 'fulfilled')
}

/** Starts over with an empty memory. */
export const startOver = () => location.replace(import.meta.env.DEV ? '/?phone' : '/')

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Null on the computer itself. */
export function useRemote(): RemoteConnection | null {
  const read = () => connection && `${connection.state} ${connection.neverAuto} ${connection.computer} ${connection.problem ?? ''}`
  useSyncExternalStore(subscribe, read, read)
  return connection
}

/** The person chose on the computer that phones never work in Auto, so it is not offered here. */
export const useNeverAuto = (): boolean => useRemote()?.neverAuto === true

/** Nothing can be sent now: the computer is out of reach. A short gap does not count. */
export function useAway(): boolean {
  const state = useRemote()?.state
  return state === 'computer-away' || state === 'refused' || state === 'removed'
}
