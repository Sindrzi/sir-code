import { afterEach, describe, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'

import type { PhoneAgent } from '../src/app/lib/platform'
import { localTransport, setTransport } from '../src/app/lib/transport'
import { connectPhone } from '../src/app/remote/phone'
import { attach, forgetEverything } from '../src/app/remote/session'
import type { RemoteConnection } from '../src/app/remote/connection'
import type { FromEngine, ToEngine } from '../src/shared/phoneEngine'

// The page's side of the agent in the phone: a worker is played here, one that
// answers what each test says.

type Played = { heard: ToEngine[]; say(message: FromEngine): void; crash(): void; ended: boolean }
const open: RemoteConnection[] = []
afterEach(() => open.splice(0).forEach((one) => one.close()))

function phone(call: PhoneAgent['call'] = async () => ({})) {
  const workers: Played[] = []
  const agent: PhoneAgent = {
    call,
    start() {
      const worker = { onmessage: null, onerror: null } as unknown as Worker
      const played: Played = {
        heard: [],
        say: (data) => worker.onmessage?.({ data } as MessageEvent),
        crash: () => worker.onerror?.({} as ErrorEvent),
        ended: false,
      }
      worker.postMessage = (message: ToEngine) => void played.heard.push(message)
      worker.terminate = () => void (played.ended = true)
      workers.push(played)
      return worker
    },
  }
  const remote = connectPhone('secret', agent)
  open.push(remote)
  return { remote, workers, now: () => workers.at(-1)! }
}
const asked = (worker: Played) => worker.heard.flatMap((message) => ('ask' in message ? [message] : []))
const text = (value: string) => new TextEncoder().encode(value)

describe('the way to the agent in the phone', () => {
  test('an answer is read while it is written', async () => {
    const { remote, now } = phone()
    expect(now().heard).toEqual([{ start: { secret: 'secret' } }])
    const ready = remote.transport.ready()
    expect(remote.state).toBe('connecting')
    now().say({ ready: true })
    expect(await ready).toBe(true)

    const waiting = remote.transport.send('/chat', { method: 'POST', body: '{}' })
    const { ask, path, method, body } = asked(now())[0]!
    expect([path, method, body]).toEqual(['/api/chat', 'POST', '{}'])
    now().say({ head: ask, status: 200, headers: [['content-type', 'text/plain']] })
    const response = await waiting
    expect(response.headers.get('content-type')).toBe('text/plain')
    const reader = response.body!.getReader()
    now().say({ part: ask, data: text('one') })
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('one')
    now().say({ part: ask, data: text('two') })
    now().say({ end: ask })
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('two')
    expect((await reader.read()).done).toBe(true)
  })

  test('an answer without a body has none, and a file has its own way', async () => {
    const { remote, now } = phone()
    now().say({ ready: true })
    const waiting = remote.transport.file!('/files/chat/a/b.png')
    const { ask, path } = asked(now())[0]!
    expect(path).toBe('/files/chat/a/b.png')
    now().say({ head: ask, status: 204, headers: [] })
    now().say({ end: ask })
    expect((await waiting).body).toBeNull()
  })

  test('who stops reading, or asking, is heard by the agent', async () => {
    const { remote, now } = phone()
    now().say({ ready: true })
    const stop = new AbortController()
    const first = remote.transport.send('/chat', { signal: stop.signal })
    stop.abort()
    await expect(first).rejects.toThrow()
    const second = remote.transport.send('/chat')
    now().say({ head: asked(now())[1]!.ask, status: 200, headers: [] })
    await (await second).body!.cancel()
    expect(now().heard.flatMap((message) => ('stop' in message ? [message.stop] : []))).toEqual(asked(now()).map(({ ask }) => ask))
  })

  test('what the agent needs of the phone is asked there, and a refusal goes back as one', async () => {
    const calls: [string, object][] = []
    const { now } = phone(async (what, options) => {
      calls.push([what, options])
      if (what === 'copyStart') throw new Error('no copy')
      return { status: 200 }
    })
    now().say({ tell: 1, what: 'webOpen', options: { id: '1' } })
    now().say({ tell: 2, what: 'copyStart', options: {} })
    await Bun.sleep(0)
    expect(calls).toEqual([['webOpen', { id: '1' }], ['copyStart', {}]])
    expect(now().heard.slice(1)).toEqual([{ told: 1, value: { status: 200 } }, { told: 2, error: 'no copy' }])
  })

  test('after the phone slept a new agent goes on, and what was asked of the old one ends', async () => {
    const { remote, workers, now } = phone()
    now().say({ ready: true })
    const lost = remote.transport.send('/chat')
    const reading = remote.transport.send('/other')
    now().say({ head: asked(now())[1]!.ask, status: 200, headers: [] })
    const response = await reading
    now().say({ again: true })
    await expect(lost).rejects.toThrow('stopped')
    await expect(response.text()).rejects.toThrow('stopped')
    expect(workers).toHaveLength(2)
    expect(workers[0]!.ended).toBe(true)
    expect(remote.state).toBe('connecting')
    // The old one has no more to say.
    workers[0]!.say({ failed: 'late' })
    now().say({ ready: true })
    expect(remote.state).toBe('online')
  })

  test('one that did not start says why, and starts again when it is asked to', async () => {
    const { remote, workers, now } = phone()
    const ready = remote.transport.ready()
    now().say({ failed: 'No space.' })
    expect([remote.state, remote.problem, await ready]).toEqual(['computer-away', 'No space.', false])
    await expect(remote.transport.send('/me')).rejects.toThrow('No space.')
    remote.wake()
    expect([remote.state, remote.problem, workers.length]).toEqual(['connecting', '', 2])
    now().crash()
    expect(remote.state).toBe('computer-away')
    remote.wake()
    now().say({ ready: true })
    // A later mistake in it is no reason to take it away.
    now().crash()
    expect(remote.state).toBe('online')
  })

  test('everything can be deleted, also when it did not open', async () => {
    const { remote, now, workers } = phone()
    now().say({ failed: 'No space.' })
    const gone = remote.forget!()
    expect(workers).toHaveLength(2)
    expect(now().heard.at(-1)).toEqual({ clear: true })
    now().say({ cleared: true })
    await gone
    const failed = remote.forget!()
    now().say({ failed: 'Try again.' })
    await expect(failed).rejects.toThrow('Try again.')
  })

  test('leaving the account or a computer does not touch the chats of a guest', async () => {
    const { remote, now } = phone()
    now().say({ ready: true })
    const before = [globalThis.localStorage, globalThis.sessionStorage]
    Object.assign(globalThis, { localStorage: { removeItem() {} }, sessionStorage: { clear() {} } })
    try {
      attach(new QueryClient(), remote, null)
      await forgetEverything('cloud')
      expect(now().heard.some((message) => 'clear' in message)).toBe(false)
      // Not in use any more, so there is nobody to delete them.
      expect(await forgetEverything('phone')).toBe(false)
    } finally {
      Object.assign(globalThis, { localStorage: before[0], sessionStorage: before[1] })
      setTransport(localTransport())
    }
  })
})
