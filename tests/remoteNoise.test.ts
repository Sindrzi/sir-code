import { expect, test } from 'bun:test'
import { x25519 } from '@noble/curves/ed25519.js'

import { handshake, newKeyPair, sixDigits, type Handshake, type KeyPair, type NoiseSession } from '../src/shared/remote/noise'
import { vectors } from './fixtures/noise-vectors.json'

const hex = (bytes: Uint8Array) => bytes.toHex()
const bytes = (text: string) => Uint8Array.fromHex(text)
const text = (value: string) => new TextEncoder().encode(value)
const pair = (secret: string): KeyPair => ({ secretKey: bytes(secret), publicKey: x25519.getPublicKey(bytes(secret)) })
const flipped = (message: Uint8Array, at: number) => message.map((byte, index) => (index === at ? byte ^ 1 : byte))

for (const vector of vectors) {
  test(`${vector.protocol_name} matches ${new URL(vector.source).pathname.split('/')[2]}`, () => {
    const pattern = vector.protocol_name.includes('psk2') ? 'IKpsk2' : 'IK'
    const psk = vector.init_psks?.[0] ? bytes(vector.init_psks[0]) : undefined
    const phone = handshake({
      pattern, psk, initiator: true, prologue: bytes(vector.init_prologue),
      own: pair(vector.init_static), ephemeral: pair(vector.init_ephemeral), remote: bytes(vector.init_remote_static),
    })
    const computer = handshake({
      pattern, psk, initiator: false, prologue: bytes(vector.resp_prologue),
      own: pair(vector.resp_static), ephemeral: pair(vector.resp_ephemeral),
    })
    vector.messages.forEach(({ payload, ciphertext }, index) => {
      const [from, to] = index % 2 ? [computer, phone] : [phone, computer]
      const sent = index < 2 ? from.write(bytes(payload)) : from.done!.encrypt(bytes(payload))
      expect(hex(sent)).toBe(ciphertext)
      expect(hex(index < 2 ? to.read(sent) : to.done!.decrypt(sent))).toBe(payload)
    })
    expect(vector.messages.length).toBeGreaterThan(3)
    if (vector.handshake_hash) expect(hex(phone.done!.handshakeHash)).toBe(vector.handshake_hash)
    expect(hex(computer.done!.handshakeHash)).toBe(hex(phone.done!.handshakeHash))
    expect(hex(computer.remoteKey!)).toBe(hex(pair(vector.init_static).publicKey))
    expect(hex(phone.done!.remoteKey)).toBe(vector.init_remote_static)
  })
}

test('the published vectors cover both patterns', () => {
  expect(new Set(vectors.map((vector) => vector.protocol_name)).size).toBe(2)
})

type Options = Partial<Parameters<typeof handshake>[0]>
const secret = () => crypto.getRandomValues(new Uint8Array(32))

function sides(phoneOptions: Options = {}, computerOptions: Options = {}) {
  const own = newKeyPair()
  const psk = secret()
  const base = { pattern: 'IKpsk2' as const, prologue: text('sircode'), psk }
  const phone = handshake({ ...base, initiator: true, own: newKeyPair(), remote: own.publicKey, ...phoneOptions })
  const computer = handshake({ ...base, initiator: false, own, ...computerOptions })
  return { phone, computer }
}

function connected(): { phone: NoiseSession; computer: NoiseSession } {
  const { phone, computer } = sides()
  computer.read(phone.write())
  phone.read(computer.write())
  return { phone: phone.done!, computer: computer.done! }
}

const refusesEverything = (session: NoiseSession, valid: Uint8Array) => {
  expect(() => session.decrypt(valid)).toThrow()
  expect(() => session.encrypt(text('more'))).toThrow()
}
const deadHandshake = (side: Handshake, valid?: Uint8Array) => {
  expect(side.done).toBeNull()
  expect(() => side.write()).toThrow()
  if (valid) expect(() => side.read(valid)).toThrow()
}

test('both sides talk in both directions, empty messages included', () => {
  const { phone, computer } = connected()
  for (const message of ['', 'zażółć', 'x'.repeat(60_000)]) {
    expect(computer.decrypt(phone.encrypt(text(message)))).toEqual(text(message))
    expect(phone.decrypt(computer.encrypt(text(message)))).toEqual(text(message))
  }
})

test('a flipped bit ends the session', () => {
  const { phone, computer } = connected()
  const good = phone.encrypt(text('hello'))
  expect(() => computer.decrypt(flipped(good, 2))).toThrow()
  refusesEverything(computer, good)
})

test('a replayed message ends the session', () => {
  const { phone, computer } = connected()
  const first = phone.encrypt(text('one'))
  const second = phone.encrypt(text('two'))
  computer.decrypt(first)
  expect(() => computer.decrypt(first)).toThrow()
  refusesEverything(computer, second)
})

test('a message out of order ends the session', () => {
  const { phone, computer } = connected()
  const first = phone.encrypt(text('one'))
  const second = phone.encrypt(text('two'))
  expect(() => computer.decrypt(second)).toThrow()
  refusesEverything(computer, first)
})

test('a message sent back to its sender ends the session', () => {
  const { phone } = connected()
  expect(() => phone.decrypt(phone.encrypt(text('one')))).toThrow()
})

test('messages too long or too short for Noise are refused', () => {
  expect(() => connected().phone.encrypt(new Uint8Array(65_520))).toThrow()
  expect(connected().phone.encrypt(new Uint8Array(65_519)).length).toBe(65_535)
  expect(() => connected().phone.decrypt(new Uint8Array(65_536))).toThrow()
  expect(() => connected().phone.decrypt(new Uint8Array(15))).toThrow()
  expect(() => sides().phone.write(new Uint8Array(65_535))).toThrow()
})

test('with a wrong pairing secret neither side gets through', () => {
  const { phone, computer } = sides({ psk: secret() })
  // The secret is first mixed in at the end of the second message, so the
  // computer cannot tell yet: it learns it from the first message after.
  computer.read(phone.write())
  const answer = computer.write()
  expect(() => phone.read(answer)).toThrow()
  deadHandshake(phone, answer)
  expect(() => computer.done!.decrypt(new Uint8Array(20))).toThrow()
  expect(() => computer.done!.encrypt(text('hi'))).toThrow()
})

test('a wrong computer key is refused, and nothing is known about the sender', () => {
  const { phone, computer } = sides({ remote: newKeyPair().publicKey })
  expect(() => computer.read(phone.write())).toThrow()
  expect(computer.remoteKey).toBeNull()
  deadHandshake(computer)
})

test('another prologue or another pattern is refused', () => {
  const prologue = sides({ prologue: text('else') })
  expect(() => prologue.computer.read(prologue.phone.write())).toThrow()
  const pattern = sides({ pattern: 'IK', psk: undefined })
  expect(() => pattern.computer.read(pattern.phone.write())).toThrow()
})

test('a flip in any byte of the first message is refused', () => {
  for (let at = 0; at < 96; at++) {
    const { phone, computer } = sides()
    const message = phone.write()
    expect(() => computer.read(flipped(message, at))).toThrow()
    expect(computer.remoteKey).toBeNull()
    deadHandshake(computer, message)
  }
})

test('a flip in any byte of the answer is refused', () => {
  for (let at = 0; at < 48; at++) {
    const { phone, computer } = sides()
    computer.read(phone.write())
    const answer = computer.write()
    expect(() => phone.read(flipped(answer, at))).toThrow()
    deadHandshake(phone, answer)
  }
})

test('cut handshake messages are refused', () => {
  for (const length of [0, 31, 32, 79, 80, 95]) {
    const { phone, computer } = sides()
    expect(() => computer.read(phone.write().subarray(0, length))).toThrow()
  }
})

// Keys that give a shared secret anybody can compute (RFC 7748, section 6.1).
const lowOrder = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
  '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
]
for (const key of lowOrder) {
  test(`the low-order key ${key.slice(0, 8)} is refused`, () => {
    expect(() => sides({ remote: bytes(key) }).phone.write()).toThrow()
    const { phone, computer } = sides()
    const message = phone.write()
    message.set(bytes(key))
    expect(() => computer.read(message)).toThrow()
    deadHandshake(computer)
  })
}

test('the steps cannot be taken out of turn', () => {
  expect(() => sides().phone.read(new Uint8Array(96))).toThrow()
  expect(() => sides().computer.write()).toThrow()
  const { phone, computer } = sides()
  computer.read(phone.write())
  expect(computer.done).toBeNull()
  expect(() => phone.write()).toThrow()
  deadHandshake(phone, computer.write())
})

test('a finished handshake takes no more messages', () => {
  const { phone, computer } = sides()
  computer.read(phone.write())
  phone.read(computer.write())
  expect(() => computer.read(new Uint8Array(96))).toThrow()
  expect(() => phone.write()).toThrow()
  // The session that came out of it is not affected.
  expect(computer.done!.decrypt(phone.done!.encrypt(text('hi')))).toEqual(text('hi'))
})

test('missing or misplaced keys are refused before anything is sent', () => {
  expect(() => sides({ psk: undefined })).toThrow()
  expect(() => sides({ psk: new Uint8Array(31) })).toThrow()
  expect(() => sides({ pattern: 'IK' })).toThrow()
  expect(() => sides({ remote: undefined })).toThrow()
  expect(() => sides({}, { remote: newKeyPair().publicKey })).toThrow()
})

test('every handshake uses a fresh key', () => {
  const options = { pattern: 'IK' as const, initiator: true, prologue: text(''), own: newKeyPair(), remote: newKeyPair().publicKey }
  expect(hex(handshake(options).write())).not.toBe(hex(handshake(options).write()))
})

test('both sides show the same six digits, and another handshake shows others', () => {
  const { phone, computer } = connected()
  expect(sixDigits(phone.handshakeHash)).toBe(sixDigits(computer.handshakeHash))
  expect(sixDigits(phone.handshakeHash)).toMatch(/^\d{3} \d{3}$/)
  const many = new Set(Array.from({ length: 50 }, () => sixDigits(secret())))
  expect(many.size).toBeGreaterThan(45)
})

test('six digits are spread evenly, with leading zeros kept', () => {
  const tens = new Array(10).fill(0)
  let leadingZero = false
  for (let n = 0; n < 20_000; n++) {
    const digits = sixDigits(secret())
    if (digits.length !== 7) throw new Error(digits)
    tens[Number(digits[0])]++
    leadingZero ||= digits.startsWith('00')
  }
  expect(leadingZero).toBe(true)
  // 2000 expected in each; 6 standard deviations is about 255.
  for (const count of tens) expect(Math.abs(count - 2_000)).toBeLessThan(260)
})
