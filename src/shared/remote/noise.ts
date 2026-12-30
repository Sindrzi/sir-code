// The encrypted channel between a phone and this computer: the Noise protocol
// (noiseprotocol.org, revision 34), suite 25519_ChaChaPoly_SHA256. Only the
// order of the steps lives here; every primitive comes from @noble, and the
// result must match the published test vectors byte for byte.

import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concatBytes } from '@noble/hashes/utils.js'

export type KeyPair = { publicKey: Uint8Array; secretKey: Uint8Array }

/** Any throw ends the session for good, in both directions. */
export type NoiseSession = {
  encrypt(plain: Uint8Array): Uint8Array
  decrypt(cipher: Uint8Array): Uint8Array
  readonly handshakeHash: Uint8Array
  readonly remoteKey: Uint8Array
}

/**
 * The initiator writes, then reads; the other side reads, then writes. Any
 * throw ends the handshake for good. `remoteKey` is null until it is known.
 *
 * When the other side is `done`, it has seen only a first message, which could
 * be an old one sent again: act on nothing until a session message decrypts.
 */
export type Handshake = {
  write(payload?: Uint8Array): Uint8Array
  read(message: Uint8Array): Uint8Array
  readonly done: NoiseSession | null
  readonly remoteKey: Uint8Array | null
}

const KEY = 32
const TAG = 16
const MAX_MESSAGE = 65_535
const EMPTY: Uint8Array = new Uint8Array(0)

export function newKeyPair(): KeyPair {
  const { publicKey, secretKey } = x25519.keygen()
  return { publicKey, secretKey }
}

function checkKey(key: Uint8Array | undefined, name: string): Uint8Array {
  if (!(key instanceof Uint8Array) || key.length !== KEY) throw new TypeError(`The ${name} must be ${KEY} bytes`)
  return key.slice()
}

/** Runs each step until one throws; after that every step throws. */
function untilFailure() {
  let failed = false
  return <T>(step: () => T): T => {
    if (failed) throw new Error('This connection has failed and cannot be used')
    try {
      return step()
    } catch (error) {
      failed = true
      throw error
    }
  }
}

/** One key and its counter. The counter is never sent, so a message that is
 * replayed, lost or out of order does not decrypt. */
function cipherState(key: Uint8Array) {
  let count = 0
  const cipher = (ad: Uint8Array) => {
    // Noise allows 2^64 - 2; a number stops counting exactly before that.
    if (count >= Number.MAX_SAFE_INTEGER) throw new Error('This key has been used up')
    const nonce = new Uint8Array(12)
    new DataView(nonce.buffer).setBigUint64(4, BigInt(count), true)
    count++
    return chacha20poly1305(key, nonce, ad)
  }
  return {
    encrypt(plain: Uint8Array, ad = EMPTY) {
      if (plain.length > MAX_MESSAGE - TAG) throw new RangeError('The message is too long')
      return cipher(ad).encrypt(plain)
    },
    decrypt(message: Uint8Array, ad = EMPTY) {
      if (message.length < TAG || message.length > MAX_MESSAGE) throw new RangeError('The message has a wrong length')
      return cipher(ad).decrypt(message)
    },
  }
}
type CipherState = ReturnType<typeof cipherState>

/** The spec's SymmetricState: what both sides have agreed on so far. */
function symmetricState(protocol: string) {
  const name = new TextEncoder().encode(protocol)
  let hash: Uint8Array = new Uint8Array(KEY)
  if (name.length <= KEY) hash.set(name)
  else hash = sha256(name)
  let chain: Uint8Array = hash
  let cipher: CipherState | null = null

  const derive = (input: Uint8Array, keys: number): Uint8Array[] => {
    const out = hkdf(sha256, input, chain, EMPTY, keys * KEY)
    return Array.from({ length: keys }, (_, index) => out.slice(index * KEY, (index + 1) * KEY))
  }
  const mixHash = (data: Uint8Array) => {
    hash = sha256(concatBytes(hash, data))
  }
  const current = () => {
    if (!cipher) throw new Error('No key has been agreed yet')
    return cipher
  }
  return {
    mixHash,
    mixKey(input: Uint8Array) {
      const [next, key] = derive(input, 2)
      chain = next
      cipher = cipherState(key)
    },
    mixKeyAndHash(input: Uint8Array) {
      const [next, extra, key] = derive(input, 3)
      chain = next
      mixHash(extra)
      cipher = cipherState(key)
    },
    encryptAndHash(plain: Uint8Array) {
      const sealed = current().encrypt(plain, hash)
      mixHash(sealed)
      return sealed
    },
    decryptAndHash(sealed: Uint8Array) {
      const plain = current().decrypt(sealed, hash)
      mixHash(sealed)
      return plain
    },
    finish() {
      const [toResponder, toInitiator] = derive(EMPTY, 2).map(cipherState)
      return { toResponder, toInitiator, hash: hash.slice() }
    },
  }
}

export function handshake(options: {
  pattern: 'IK' | 'IKpsk2'
  initiator: boolean
  prologue: Uint8Array
  own: KeyPair
  /** The computer's key. The initiator must know it; the other side learns the initiator's. */
  remote?: Uint8Array
  psk?: Uint8Array
  /** For the test vectors only: a repeated ephemeral key breaks the encryption. */
  ephemeral?: KeyPair
}): Handshake {
  const { pattern, initiator } = options
  if (pattern !== 'IK' && pattern !== 'IKpsk2') throw new TypeError('Unknown handshake pattern')
  if ((pattern === 'IKpsk2') !== (options.psk !== undefined)) throw new TypeError('A pairing secret belongs to IKpsk2, and only there')
  if (initiator !== (options.remote !== undefined)) throw new TypeError('The initiator, and only the initiator, names the other side')
  const own = { publicKey: checkKey(options.own.publicKey, 'public key'), secretKey: checkKey(options.own.secretKey, 'secret key') }
  const psk = options.psk && checkKey(options.psk, 'pairing secret')

  const state = symmetricState(`Noise_${pattern}_25519_ChaChaPoly_SHA256`)
  const guard = untilFailure()
  let turn: 'write' | 'read' | 'over' = initiator ? 'write' : 'read'
  let ephemeral: KeyPair | null = null
  let remoteEphemeral: Uint8Array = EMPTY
  let remote = initiator ? checkKey(options.remote, "other side's key") : EMPTY
  let remoteKnown = initiator
  let done: NoiseSession | null = null

  state.mixHash(options.prologue)
  state.mixHash(initiator ? remote : own.publicKey)

  // x25519 throws when the result is all zeros, so a low-order key sent by the
  // other side cannot force a secret that everybody knows.
  const mixShared = (mine: KeyPair, theirs: Uint8Array) => state.mixKey(x25519.getSharedSecret(mine.secretKey, theirs))
  const mixEphemeral = (key: Uint8Array) => {
    state.mixHash(key)
    if (psk) state.mixKey(key)
  }
  const take = (expected: 'write' | 'read') => {
    if (turn !== expected) throw new Error(turn === 'over' ? 'The handshake is over' : `It is not time to ${expected}`)
  }
  const newEphemeral = () => {
    ephemeral = options.ephemeral ?? newKeyPair()
    mixEphemeral(ephemeral.publicKey)
    return ephemeral
  }
  const finish = () => {
    const { toResponder, toInitiator, hash } = state.finish()
    done = session(initiator ? toResponder : toInitiator, initiator ? toInitiator : toResponder, hash, remote)
    ephemeral = null
    turn = 'over'
  }

  return {
    write: (payload = EMPTY) =>
      guard(() => {
        take('write')
        const mine = newEphemeral()
        const parts = [mine.publicKey]
        if (initiator) {
          mixShared(mine, remote) // es
          parts.push(state.encryptAndHash(own.publicKey)) // s
          mixShared(own, remote) // ss
        } else {
          mixShared(mine, remoteEphemeral) // ee
          mixShared(mine, remote) // se
          if (psk) state.mixKeyAndHash(psk)
        }
        parts.push(state.encryptAndHash(payload))
        const message = concatBytes(...parts)
        if (message.length > MAX_MESSAGE) throw new RangeError('The message is too long')
        if (initiator) turn = 'read'
        else finish()
        return message
      }),
    read: (message) =>
      guard(() => {
        take('read')
        if (message.length > MAX_MESSAGE || message.length < KEY) throw new RangeError('The message has a wrong length')
        remoteEphemeral = message.slice(0, KEY)
        mixEphemeral(remoteEphemeral)
        let rest = message.subarray(KEY)
        if (initiator) {
          mixShared(ephemeral!, remoteEphemeral) // ee
          mixShared(own, remoteEphemeral) // se
          if (psk) state.mixKeyAndHash(psk)
        } else {
          mixShared(own, remoteEphemeral) // es
          remote = state.decryptAndHash(rest.subarray(0, KEY + TAG)) // s
          rest = rest.subarray(KEY + TAG)
          mixShared(own, remote) // ss
        }
        const payload = state.decryptAndHash(rest)
        remoteKnown = true
        if (initiator) finish()
        else turn = 'write'
        return payload
      }),
    get done() {
      return done
    },
    get remoteKey() {
      return remoteKnown ? remote.slice() : null
    },
  }
}

function session(sending: CipherState, receiving: CipherState, hash: Uint8Array, remote: Uint8Array): NoiseSession {
  const guard = untilFailure()
  return {
    encrypt: (plain) => guard(() => sending.encrypt(plain)),
    decrypt: (message) => guard(() => receiving.decrypt(message)),
    get handshakeHash() {
      return hash.slice()
    },
    get remoteKey() {
      return remote.slice()
    },
  }
}

/**
 * The digits a person compares on both devices, like "482 913". 256 bits spread
 * over a million values are even to within one part in 2^236.
 */
export function sixDigits(handshakeHash: Uint8Array): string {
  if (handshakeHash.length !== KEY) throw new TypeError('A handshake hash is 32 bytes')
  const label = new TextEncoder().encode('sircode six digits')
  const number = sha256(concatBytes(label, handshakeHash)).reduce((rest, byte) => (rest * 256 + byte) % 1_000_000, 0)
  const digits = String(number).padStart(6, '0')
  return `${digits.slice(0, 3)} ${digits.slice(3)}`
}
