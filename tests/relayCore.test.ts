import { expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'

// @ts-expect-error plain ESM module shared with the desktop app
import { LIMITS, createRelay, hashOf } from '../relay/core.mjs'

const secret = () => randomBytes(32).toString('base64url')
const bytes = (...values: number[]) => new Uint8Array(values)
const json = (value: unknown) => JSON.stringify(value)

function setup(options: Record<string, unknown> = {}) {
  let time = 1_000_000
  const saved = new Map<string, string>()
  const writes = { count: 0 }
  const store = {
    get: (id: string) => (saved.has(id) ? JSON.parse(saved.get(id)!) : undefined),
    put: (id: string, room: unknown) => void (writes.count++, saved.set(id, json(room))),
    delete: (id: string) => void (writes.count++, saved.delete(id)),
  }
  const start = (sockets: unknown[] = []) => createRelay({ store, now: () => time, sockets, ...options })
  let relay = start()
  const live = new Set<ReturnType<typeof connect>>()

  function connect(address = '10.0.0.1') {
    const got: unknown[] = []
    const client = {
      got,
      ended: null as { code: number; reason: string } | null,
      stuck: 0,
      quiet: false,
      socket: {
        address,
        state: null as unknown,
        since: time,
        send: (data: string | Uint8Array) => void got.push(typeof data === 'string' ? JSON.parse(data) : [...data]),
        close: (code: number, reason: string) => {
          client.ended ??= { code, reason }
          live.delete(client)
        },
        waiting: () => client.stuck,
        heard: () => (client.quiet ? client.socket.since : time),
      },
      say: (data: unknown) => relay.message(client.socket, data instanceof Uint8Array || typeof data === 'string' ? data : json(data)),
      leave: () => {
        live.delete(client)
        relay.close(client.socket)
      },
      take: () => got.splice(0),
    }
    live.add(client)
    relay.open(client.socket)
    return client
  }

  const own = secret()
  const id = hashOf(own) as string
  return {
    id,
    own,
    saved,
    writes,
    connect,
    computer: (address?: string) => {
      const client = connect(address)
      client.say({ role: 'computer', id, secret: own })
      return client
    },
    phone: (token: string, address?: string) => {
      const client = connect(address)
      client.say({ role: 'phone', id, token })
      return client
    },
    pairing: (ticket: string, address?: string) => {
      const client = connect(address)
      client.say({ role: 'phone', id, ticket })
      return client
    },
    wait: (ms: number) => void (time += ms),
    now: () => time,
    sweep: () => relay.sweep(),
    /** What hibernation does: the memory is gone, the sockets and the store stay. */
    sleep: () => {
      for (const client of live) client.socket.state = JSON.parse(json(client.socket.state))
      relay = start([...live].map((client) => client.socket))
    },
  }
}

const refused = { ok: false, reason: 'refused' }

test('a computer gets in only with the secret behind its id', () => {
  const { id, connect, computer } = setup()
  const thief = connect()
  thief.say({ role: 'computer', id, secret: secret() })
  expect(thief.got).toEqual([refused])
  expect(thief.ended).not.toBeNull()
  expect(computer().got).toEqual([{ ok: true, online: true }])
})

test('an unknown token gets the same answer as an unknown computer', () => {
  const { computer, connect, phone } = setup()
  computer().say({ allow: [hashOf(secret())] })
  const stranger = phone(secret())
  const lost = connect()
  lost.say({ role: 'phone', id: hashOf(secret()), token: secret() })
  expect(stranger.got).toEqual([refused])
  expect(lost.got).toEqual(stranger.got)
  expect(lost.ended).toEqual(stranger.ended!)
})

test('anything but a clean first message is refused', () => {
  const { id, own, connect } = setup()
  const token = secret()
  const bad = [
    'hello', 'null', '[]', '{}', bytes(1, 2, 3),
    { role: 'phone', id }, { role: 'phone', id, token, ticket: token }, { role: 'phone', id, token: 'short' },
    { role: 'phone', id: 'x', token }, { role: 'phone', id, token: { length: 43 } }, { role: 'admin', id, secret: own },
    { role: 'computer', id, secret: own, padding: 'x'.repeat(1024) },
  ]
  bad.forEach((message, index) => {
    const client = connect(`10.0.1.${index}`)
    client.say(message)
    expect(client.got).toEqual([refused])
    expect(client.ended).not.toBeNull()
  })
})

test('a connection that does not sign in is closed after 5 seconds', () => {
  const { connect, computer, wait, sweep } = setup()
  const silent = connect()
  const good = computer()
  wait(4_999)
  sweep()
  expect(silent.ended).toBeNull()
  wait(1)
  sweep()
  expect(silent.ended?.reason).toBe('no sign-in')
  expect(good.ended).toBeNull()
})

test('strangers who only connect cannot pile up', () => {
  const { connect } = setup()
  const waiting = Array.from({ length: LIMITS.unsigned + 5 }, () => connect())
  expect(waiting.filter((client) => client.ended).length).toBe(5)
  expect(waiting.at(-1)!.ended).toBeNull()
})

test('bytes go both ways, marked with the connection number', () => {
  const { computer, phone } = setup()
  const token = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  const mobile = phone(token)
  expect(mobile.take()).toEqual([{ ok: true, online: true }])
  expect(desk.take()).toEqual([{ ok: true, online: true }, { open: 1, via: 'token', token: hashOf(token) }])
  mobile.say(bytes(7, 8))
  expect(desk.take()).toEqual([[0, 0, 0, 1, 7, 8]])
  desk.say(bytes(0, 0, 0, 1, 9))
  expect(mobile.take()).toEqual([[9]])
  mobile.leave()
  expect(desk.take()).toEqual([{ closed: 1 }])
  desk.say(bytes(0, 0, 0, 1, 9))
  expect(desk.ended).toBeNull()
})

test("two phones never see each other's bytes, and numbers are not reused", () => {
  const { computer, phone } = setup()
  const [a, b] = [secret(), secret()]
  const desk = computer()
  desk.say({ allow: [hashOf(a), hashOf(b)] })
  const first = phone(a)
  const second = phone(b)
  first.take()
  second.take()
  desk.say(bytes(0, 0, 0, 1, 11))
  desk.say(bytes(0, 0, 0, 2, 22))
  desk.say(bytes(0, 0, 0, 3, 33))
  expect(first.got).toEqual([[11]])
  expect(second.got).toEqual([[22]])
  first.leave()
  phone(a)
  expect(desk.got.filter((item) => (item as { open?: number }).open).map((item) => (item as { open: number }).open)).toEqual([1, 2, 3])
})

test('two computers on one relay stay apart', () => {
  const { computer, phone, connect } = setup()
  const token = secret()
  const other = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  const laptop = connect()
  laptop.say({ role: 'computer', id: hashOf(other), secret: other })
  const mobile = phone(token)
  mobile.take()
  laptop.take()
  laptop.say(bytes(0, 0, 0, 1, 5))
  mobile.say(bytes(6))
  laptop.say({ allow: [] })
  expect(mobile.got).toEqual([])
  expect(mobile.ended).toBeNull()
  expect(laptop.got).toEqual([])
})

test('a ticket works once', () => {
  const { computer, pairing, now } = setup()
  const ticket = secret()
  const desk = computer()
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 120_000 } })
  desk.take()
  const mobile = pairing(ticket)
  expect(mobile.got).toEqual([{ ok: true, online: true }])
  expect(desk.got).toEqual([{ open: 1, via: 'ticket' }])
  expect(pairing(ticket).got).toEqual([refused])
  desk.say({ close: 1 })
  expect(mobile.ended).not.toBeNull()
})

test('a ticket does not work after its time, after it is taken back, or as a token', () => {
  const { computer, pairing, phone, now, wait } = setup()
  const ticket = secret()
  const desk = computer()
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 1_000 } })
  expect(phone(ticket).got).toEqual([refused])
  wait(1_000)
  expect(pairing(ticket).got).toEqual([refused])
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 1_000 } })
  desk.say({ ticket: null })
  expect(pairing(ticket).got).toEqual([refused])
  // However long the computer asks for, a code lives two minutes.
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 1e9 } })
  wait(120_000)
  expect(pairing(ticket).got).toEqual([refused])
})

test('a pairing phone needs the computer there, and does not outlive its connection', () => {
  const { computer, pairing, now } = setup()
  const ticket = secret()
  const desk = computer()
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 60_000 } })
  desk.leave()
  expect(pairing(ticket).got).toEqual([{ ok: false, reason: 'offline' }])
  const back = computer()
  const mobile = pairing(ticket)
  expect(mobile.got).toEqual([{ ok: true, online: true }])
  back.leave()
  expect(mobile.ended).not.toBeNull()
})

test('removing a phone closes it at once and keeps the others', () => {
  const { computer, phone } = setup()
  const [a, b] = [secret(), secret()]
  const desk = computer()
  desk.say({ allow: [hashOf(a), hashOf(b)] })
  const gone = phone(a)
  const kept = phone(b)
  desk.take()
  desk.say({ allow: [hashOf(b)] })
  expect(gone.ended?.reason).toBe('removed')
  expect(kept.ended).toBeNull()
  expect(desk.got).toEqual([{ closed: 1 }])
  expect(phone(a).got).toEqual([refused])
  // Bytes already on their way from a removed phone go nowhere.
  desk.take()
  gone.say(bytes(1))
  expect(desk.got).toEqual([])
})

test('a phone waits while the computer is away and hears when it returns', () => {
  const { computer, phone } = setup()
  const token = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  const mobile = phone(token)
  mobile.take()
  desk.leave()
  expect(mobile.take()).toEqual([{ online: false }])
  mobile.say(bytes(1))
  const late = phone(token, '10.0.0.2')
  expect(late.take()).toEqual([{ ok: true, online: false }])
  const back = computer()
  expect(late.take()).toEqual([{ online: true }])
  expect(back.got).toEqual([{ ok: true, online: true }, { open: 2, via: 'token', token: hashOf(token) }])
})

test('the same computer connecting again replaces its first connection', () => {
  const { computer, phone } = setup()
  const token = secret()
  const first = computer()
  first.say({ allow: [hashOf(token)] })
  const mobile = phone(token)
  mobile.take()
  const second = computer()
  expect(first.ended?.reason).toBe('replaced')
  // Both, so the phone starts a new handshake with the new connection.
  expect(mobile.take()).toEqual([{ online: false }, { online: true }])
  first.leave()
  first.say({ allow: [] })
  expect(mobile.ended).toBeNull()
  expect(mobile.got).toEqual([])
  second.say(bytes(0, 0, 0, 1, 4))
  expect(mobile.got).toEqual([[4]])
})

test('the same phone connecting again replaces its first connection', () => {
  const { computer, phone } = setup()
  const token = secret()
  computer().say({ allow: [hashOf(token)] })
  const old = phone(token)
  const fresh = phone(token, '172.16.0.9')
  expect(old.ended?.reason).toBe('replaced')
  expect(fresh.ended).toBeNull()
})

test('at most 8 phones at a time', () => {
  const { computer, phone, pairing, now } = setup()
  const tokens = Array.from({ length: 9 }, secret)
  const ticket = secret()
  const desk = computer()
  desk.say({ allow: tokens.map(hashOf) })
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 60_000 } })
  const phones = tokens.map((token) => phone(token))
  expect(phones[8].got).toEqual([{ ok: false, reason: 'busy' }])
  expect(pairing(ticket).got).toEqual([{ ok: false, reason: 'busy' }])
  phones[0].leave()
  // A full house did not use the ticket up.
  expect(pairing(ticket).got).toEqual([{ ok: true, online: true }])
})

test('a message holds at most 1 MB', () => {
  const { computer, phone } = setup()
  const [a, b] = [secret(), secret()]
  const desk = computer()
  desk.say({ allow: [hashOf(a), hashOf(b)] })
  const fine = phone(a)
  desk.take()
  fine.say(new Uint8Array(1024 * 1024))
  expect((desk.take()[0] as number[]).length).toBe(1024 * 1024 + 4)
  const big = phone(b)
  desk.take()
  big.say(new Uint8Array(1024 * 1024 + 1))
  expect(big.ended?.code).toBe(1009)
  expect(desk.got).toEqual([{ closed: 2 }])
  desk.say(new Uint8Array(1024 * 1024 + 5))
  expect(desk.ended?.code).toBe(1009)
})

test('10 failed sign-ins a minute for a computer and an address', () => {
  const { computer, phone, wait } = setup()
  const token = secret()
  computer().say({ allow: [hashOf(token)] })
  for (let n = 0; n < 10; n++) expect(phone(secret(), '6.6.6.6').got).toEqual([refused])
  const slow = [{ ok: false, reason: 'slow down' }]
  expect(phone(secret(), '6.6.6.6').got).toEqual(slow)
  expect(phone(secret(), '7.7.7.7').got).toEqual([refused])
  // Phones behind one router share an address: one that keeps failing must not
  // lock out the others, nor the computer beside it.
  expect(phone(token, '6.6.6.6').got).toEqual([{ ok: true, online: true }])
  expect(phone(token, '7.7.7.7').got).toEqual([{ ok: true, online: true }])
  expect(computer('6.6.6.6').got[0]).toEqual({ ok: true, online: true })
  wait(60_000)
  expect(phone(secret(), '6.6.6.6').got).toEqual([refused])
})

test('a phone that cannot keep up is cut, not buffered without end', () => {
  const { computer, phone } = setup()
  const [a, b] = [secret(), secret()]
  const desk = computer()
  desk.say({ allow: [hashOf(a), hashOf(b)] })
  const slow = phone(a)
  const quick = phone(b)
  desk.take()
  slow.stuck = LIMITS.waiting
  desk.say(bytes(0, 0, 0, 1, 5))
  expect(slow.ended?.reason).toBe('too slow')
  expect(desk.got).toEqual([{ closed: 1 }])
  expect(quick.ended).toBeNull()
})

test('a phone that floods a slow computer is cut, and the computer stays', () => {
  const { computer, phone } = setup()
  const token = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  const mobile = phone(token)
  desk.stuck = LIMITS.waiting
  mobile.say(bytes(1))
  expect(mobile.ended?.reason).toBe('too fast')
  expect(desk.ended).toBeNull()
})

test('a computer that went silent counts as gone', () => {
  const { computer, phone, wait, sweep } = setup()
  const token = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  const mobile = phone(token)
  mobile.take()
  desk.quiet = true
  wait(LIMITS.silence)
  sweep()
  expect(desk.ended?.reason).toBe('silent')
  expect(mobile.got).toEqual([{ online: false }])
})

test('a phone is not told that a silent computer is online', () => {
  const { computer, phone, wait } = setup()
  const token = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  desk.quiet = true
  wait(LIMITS.silence)
  expect(phone(token).got).toEqual([{ ok: true, online: false }])
})

test('a malformed command closes the computer and changes nothing', () => {
  const { computer, phone } = setup()
  const token = secret()
  const good = hashOf(token)
  computer().say({ allow: [good] })
  const bad = [
    'x', 'null', '[]', '{}', { allow: 'all' }, { allow: [good, 'short'] }, { allow: Array(101).fill(good) }, { allow: [], close: 1 },
    { ticket: { hash: 'x', expires: 1 } }, { ticket: { hash: good, expires: 'soon' } }, { close: 'all' }, { unknown: 1 }, bytes(0, 0, 1),
  ]
  for (const message of bad) {
    const desk = computer()
    desk.say(message)
    expect(desk.ended?.reason).toBe('bad message')
  }
  expect(phone(token).got).toEqual([{ ok: true, online: false }])
})

test('a phone has no commands', () => {
  const { computer, phone } = setup()
  const token = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  const mobile = phone(token)
  desk.take()
  mobile.say({ allow: [hashOf(token)] })
  expect(mobile.ended?.reason).toBe('bad message')
  expect(desk.got).toEqual([{ closed: 1 }])
})

test('the list, the ticket, connections and their numbers survive a sleep', () => {
  const { computer, phone, pairing, sleep, now } = setup()
  const [a, b, ticket] = [secret(), secret(), secret()]
  const desk = computer()
  desk.say({ allow: [hashOf(a), hashOf(b)] })
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 60_000 } })
  const mobile = phone(a)
  desk.take()
  mobile.take()
  sleep()
  mobile.say(bytes(1))
  expect(desk.take()).toEqual([[0, 0, 0, 1, 1]])
  desk.say(bytes(0, 0, 0, 1, 2))
  expect(mobile.take()).toEqual([[2]])
  phone(b)
  pairing(ticket)
  sleep()
  expect(pairing(ticket).got).toEqual([refused])
  expect(desk.take()).toEqual([{ open: 2, via: 'token', token: hashOf(b) }, { open: 3, via: 'ticket' }])
  desk.say({ allow: [] })
  expect(mobile.ended?.reason).toBe('removed')
})

test('only hashes are stored, and nothing for a computer without phones', () => {
  const { own, id, saved, computer, phone, pairing, now } = setup()
  const [token, ticket] = [secret(), secret()]
  const desk = computer()
  expect(saved.size).toBe(0)
  desk.say({ allow: [hashOf(token)] })
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 60_000 } })
  phone(token).say(bytes(1, 2, 3))
  const kept = json([...saved])
  expect(kept).toContain(hashOf(token))
  for (const hidden of [own, token, ticket]) expect(kept).not.toContain(hidden)
  pairing(ticket)
  desk.say({ allow: [] })
  desk.leave()
  expect(saved.has(id)).toBe(false)
})

test('a relay for named computers refuses every other one', () => {
  const mine = secret()
  const { computer, connect } = setup({ computers: [hashOf(mine)] })
  expect(computer().got).toEqual([refused])
  const desk = connect()
  desk.say({ role: 'computer', id: hashOf(mine), secret: mine })
  expect(desk.got).toEqual([{ ok: true, online: true }])
})

test('a relay with an empty list serves nobody, not even phones it knew', () => {
  const own = secret()
  const token = secret()
  const id = hashOf(own)
  const saved = { allow: [hashOf(token)], ticket: null, next: 1 }
  const store = { get: () => saved, put: () => {}, delete: () => {} }
  const { connect } = setup({ computers: [], store })
  const desk = connect()
  desk.say({ role: 'computer', id, secret: own })
  expect(desk.got).toEqual([refused])
  const mobile = connect()
  mobile.say({ role: 'phone', id, token })
  expect(mobile.got).toEqual([refused])
})

test('repeating a list or a ticket writes nothing, and does not prolong the ticket', () => {
  const { computer, pairing, writes, now, wait } = setup()
  const [list, ticket] = [[hashOf(secret()), hashOf(secret())], secret()]
  const desk = computer()
  desk.say({ allow: list })
  desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 60_000 } })
  const before = writes.count
  for (let n = 0; n < 5; n++) {
    wait(1)
    desk.say({ allow: list })
    desk.say({ ticket: { hash: hashOf(ticket), expires: now() + 60_000 } })
  }
  expect(writes.count).toBe(before)
  wait(60_000)
  expect(pairing(ticket).got).toEqual([refused])
})

test('a computer that comes and goes without phones writes nothing', () => {
  const { computer, writes } = setup()
  computer().leave()
  expect(writes.count).toBe(0)
})

test('all receivers together hold a limited number of bytes, and the slowest goes first', () => {
  const { computer, phone } = setup()
  const tokens = Array.from({ length: 6 }, secret)
  const desk = computer()
  desk.say({ allow: tokens.map(hashOf) })
  const phones = tokens.map((token) => phone(token))
  phones.forEach((client, index) => (client.stuck = index < 5 ? LIMITS.live / 5 - index : 0))
  phones[5].take()
  desk.say(bytes(0, 0, 0, 6, ...Array(20).fill(1)))
  expect(phones.map((client) => client.ended?.reason)).toEqual(['too slow', undefined, undefined, undefined, undefined, undefined])
  expect(phones[5].got.length).toBe(1)
})

test('bytes of a cut phone count until its connection is really gone', () => {
  const { computer, phone, wait } = setup()
  const token = secret()
  const desk = computer()
  desk.say({ allow: [hashOf(token)] })
  // Cut again and again, each time leaving a full buffer behind.
  const cut = Array.from({ length: LIMITS.held / LIMITS.waiting }, (_, n) => {
    const client = phone(token)
    client.stuck = LIMITS.waiting
    desk.say(bytes(0, 0, 0, n + 1, 1))
    return client
  })
  const next = phone(token)
  desk.say(bytes(0, 0, 0, cut.length + 1, 1))
  expect(next.ended?.reason).toBe('too slow')
  cut[0].leave()
  const after = phone(token)
  desk.say(bytes(0, 0, 0, cut.length + 2, 1))
  expect(after.ended).toBeNull()
  // One that never answers the goodbye cannot block the others for good.
  after.leave()
  const last = Object.assign(phone(token), { stuck: LIMITS.waiting })
  desk.say(bytes(0, 0, 0, cut.length + 3, 1))
  expect(last.ended).not.toBeNull()
  desk.quiet = false
  wait(60_000)
  const free = phone(token)
  desk.say(bytes(0, 0, 0, cut.length + 4, 1))
  expect(free.ended).toBeNull()
})
