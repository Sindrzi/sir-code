// Pairing: from the code on the computer's screen to a saved computer.

import { sha256 } from '@noble/hashes/sha2.js'
import { concatBytes } from '@noble/hashes/utils.js'

import { newKeyPair, sixDigits } from '../../shared/remote/noise'
import { fromBase64url, toBase64url } from './bytes'
import { openLink, type Link, type LinkEnd, type LINK_TIMES } from './link'
import type { Saved } from './store'

export type PairingLink = { relay: string; id: string; key: Uint8Array; secret: Uint8Array; name: string }

const START = 'sircode://pair#'

/** Reads a pairing link. Throws with words for the person; they never quote the link, which is a secret. */
export function parsePairingLink(text: string): PairingLink {
  const link = text.trim()
  if (!link.startsWith(START)) throw new Error('This is not a Sir Code pairing link. It starts with sircode://pair.')
  let body: Record<string, unknown>
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase64url(link.slice(START.length)))) as Record<string, unknown>
    if (typeof body !== 'object' || body === null) throw new Error()
  } catch {
    throw new Error('This link is damaged. Copy the whole link again.')
  }
  if (body.v !== 1) throw new Error('This link comes from another version of Sir Code. Update the app and try again.')
  const text32 = (value: unknown) => {
    try {
      return typeof value === 'string' ? fromBase64url(value, 32) : null
    } catch {
      return null
    }
  }
  const { relay, id, name } = body
  const key = text32(body.key)
  const secret = text32(body.secret)
  if (typeof relay !== 'string' || !text32(id) || !key || !secret || typeof name !== 'string' || !name.trim()) {
    throw new Error('Something is missing in this link. Make a new code on your computer.')
  }
  let address: URL | null = null
  try {
    address = new URL(relay)
  } catch {
    /* said below */
  }
  if (!address || !['ws:', 'wss:'].includes(address.protocol) || address.username || address.password || address.search || address.hash) {
    throw new Error('The address in this link does not lead to a computer. Make a new code on your computer.')
  }
  return { relay, id: id as string, key, secret, name: name.trim().slice(0, 100) }
}

/** What the relay checks instead of the secret itself. */
export const ticketOf = (secret: Uint8Array) => toBase64url(sha256(concatBytes(new TextEncoder().encode('sircode-ticket|'), secret)))

const FAILED: Record<LinkEnd | 'declined', string> = {
  refused: 'This code was already used or is too old. Make a new one on your computer.',
  offline: 'Your computer is not connected. Open Sir Code there and make a new code.',
  busy: 'Too many phones are connected to this computer.',
  'slow down': 'Too many tries. Wait a minute and make a new code.',
  unreachable: 'Could not reach your computer. Check that this phone is on the same network, or on Tailscale.',
  silent: 'Your computer did not answer. Make a new code and try again.',
  broken: 'This code does not match your computer. Make a new one and try again.',
  lost: 'The connection was lost. Make a new code on your computer.',
  declined: 'Your computer refused this phone.',
}

/**
 * Pairs with the computer of `link`. `onDigits` gets the number to compare; the
 * promise resolves after Allow there, with the open link to carry on with, or
 * rejects with words for the person.
 */
export function pair(
  link: PairingLink,
  options: { name: string; onDigits: (digits: string) => void; signal?: AbortSignal; times?: Partial<typeof LINK_TIMES> },
): Promise<{ saved: Saved; link: Link }> {
  return new Promise((resolve, reject) => {
    const own = newKeyPair()
    let digits = ''
    let channel: Link
    const fail = (reason: LinkEnd | 'declined') => {
      channel.events = {}
      options.signal?.removeEventListener('abort', stop)
      channel.close()
      reject(new Error(FAILED[reason]))
    }
    const stop = () => fail('lost')
    try {
      channel = openLink(
        { relay: link.relay, computerId: link.id, computerKey: link.key, own, credential: { ticket: ticketOf(link.secret) }, pairing: { secret: link.secret, name: options.name } },
        {
          met: (hash) => void (digits = sixDigits(hash)),
          control: (words) => {
            // Shown only now: the computer has taken the hello and shows them too.
            if (words.wait === true) options.onDigits(digits)
            else if (words.refused === true) fail('declined')
            else if (words.paired === true) {
              const { token, computer } = words
              try {
                fromBase64url(String(token), 32)
              } catch {
                return fail('broken')
              }
              options.signal?.removeEventListener('abort', stop)
              channel.events = {}
              const name = typeof computer === 'string' && computer ? computer : link.name
              resolve({
                saved: { v: 1, relay: link.relay, id: link.id, key: toBase64url(link.key), publicKey: toBase64url(own.publicKey), secretKey: toBase64url(own.secretKey), token: String(token), computer: name },
                link: channel,
              })
            }
          },
          computer: () => fail('offline'),
          closed: fail,
        },
        options.times,
      )
    } catch {
      // The web view can refuse to open an address at all.
      return reject(new Error(FAILED.unreachable))
    }
    options.signal?.addEventListener('abort', stop, { once: true })
  })
}
