// The key manager of an account: what the computer's system does for the app
// there (electron/key-store.mjs), its database does here. The keys are sealed
// with a secret that is not in the database (the service's own, or the one a
// phone's system keeps), and each under its name, so that none can be put in
// the place of another.

import type { KeyStoreKind } from '../../shared/keyStore'
import type { ServiceRequest } from '../service'

const NONCE = 12
const bytesOf = (text: string) => new TextEncoder().encode(text)

export function keysIn({ sql }: Pick<DurableObjectStorage, 'sql'>, secret: string, account: string, kind: KeyStoreKind) {
  sql.exec('CREATE TABLE IF NOT EXISTS cloud_keys (ref TEXT PRIMARY KEY, sealed BLOB NOT NULL) WITHOUT ROWID')
  let made: Promise<CryptoKey> | undefined
  const key = () =>
    (made ??= crypto.subtle
      .importKey('raw', bytesOf(secret), 'HKDF', false, ['deriveKey'])
      .then((from) => crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: bytesOf(account), info: bytesOf('sir-code keys 1') }, from, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])))

  const actions: Record<string, (input: { ref?: unknown; value?: unknown }) => Promise<object>> = {
    status: async () => ({ kind }),
    async get({ ref }) {
      const [row] = sql.exec<{ sealed: ArrayBuffer }>('SELECT sealed FROM cloud_keys WHERE ref = ?', String(ref)).toArray()
      if (!row) return { value: null }
      const sealed = new Uint8Array(row.sealed)
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, NONCE), additionalData: bytesOf(String(ref)) }, await key(), sealed.subarray(NONCE)).catch(() => null)
      return plain ? { value: new TextDecoder().decode(plain) } : { error: 'This key cannot be read any more. Remove the connection and add it again.', code: 'damaged' }
    },
    async set({ ref, value }) {
      const nonce = crypto.getRandomValues(new Uint8Array(NONCE))
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: bytesOf(String(ref)) }, await key(), bytesOf(String(value))))
      const whole = new Uint8Array(NONCE + sealed.length)
      whole.set(nonce)
      whole.set(sealed, NONCE)
      sql.exec('INSERT OR REPLACE INTO cloud_keys (ref, sealed) VALUES (?, ?)', String(ref), whole.buffer)
      return {}
    },
    remove: async ({ ref }) => (sql.exec('DELETE FROM cloud_keys WHERE ref = ?', String(ref)), {}),
    clear: async () => (sql.exec('DELETE FROM cloud_keys'), { left: 0 }),
    // A computer's database file keeps the old text of a key for a while; here there is no file to clean.
    clean: async () => ({ ok: true }),
  }
  return async (action: string, { json }: ServiceRequest): Promise<Response> => {
    const act = Object.hasOwn(actions, action) && actions[action]
    return act ? Response.json(await act((json ?? {}) as object)) : Response.json({ error: 'Unknown action' }, { status: 404 })
  }
}
