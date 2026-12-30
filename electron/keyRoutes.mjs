// The Worker's way to the keys in the system's key manager. No tool, page or
// phone comes here: a caller needs the local key, and a request a page sent is
// refused even with it. Answers go out unmasked and are never logged.

import { cleanDatabase } from './cleanDatabase.mjs'
import { KeyStoreError } from './keyStore.mjs'
import { storeReason } from '../src/shared/keyStore.ts'

/** Two sign-in tokens and an ID token fit well. */
const LONGEST = 300_000

const codeOf = (error) => (error instanceof KeyStoreError ? error.code : 'failed')

/** @param options.keys a store of providerKeys.mjs, or none in the browser version. */
export function createKeyRoutes({ keys = null, stateFolder = null, answer, log }) {
  const actions = {
    status: () => keys.status(),
    get: async ({ ref }) => ({ value: await keys.get(ref) }),
    set: async ({ ref, value }) => {
      if (typeof value !== 'string' || !value) throw new KeyStoreError('failed')
      await keys.set(ref, value)
      return { ok: true }
    },
    remove: async ({ ref }) => (await keys.remove(ref), { ok: true }),
    // Never an error: the app's own files are cleared all the same, and `left` entries of theirs stay.
    clear: async ({ place }) => {
      const code = await keys.clear(place).then(() => undefined, (error) => codeOf(error))
      return { left: (await keys.forgetFiles?.()) ?? 0, code }
    },
    clean: async () => ({ ok: Boolean(stateFolder) && (await cleanDatabase(stateFolder)) }),
  }
  return async (req, res, name) => {
    if (req.method !== 'POST' || !Object.hasOwn(actions, name)) return answer(res, 404, { error: 'Not found.' })
    if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) return answer(res, 403, { error: 'Refused.' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > LONGEST) return answer(res, 413, { error: 'Too large.' })
    }
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      /* refused below */
    }
    if (!payload || typeof payload !== 'object') return answer(res, 400, { error: 'Invalid JSON.' })
    if (!keys && name !== 'clean') return answer(res, 200, name === 'status' ? { kind: 'none', reason: storeReason('browser'), code: 'browser' } : { error: storeReason('browser'), code: 'browser' })
    try {
      return answer(res, 200, await actions[name](payload))
    } catch (error) {
      const code = codeOf(error)
      log(`keys: ${name} failed (${code})`)
      return answer(res, 200, { error: error instanceof KeyStoreError ? error.message : storeReason(code), code })
    }
  }
}
