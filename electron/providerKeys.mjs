// The key manager as the Worker reaches it in the desktop app, together with the
// two files in which the app itself had keys: search APIs and the hint for the
// next sign-in with ChatGPT.

import { CHATGPT_HINT } from '../src/shared/keyStore.ts'
import { forgetChatGptHint } from './chatgpt-auth.mjs'

/** @param options.searchApis gives the store of search-apis.mjs. */
export function createProviderKeys({ keys, searchApis, userData }) {
  const forgetHint = () => forgetChatGptHint({ userData, keys })
  return {
    ...keys,
    /** The Worker does not know the hint's entry, only that there may be one. */
    remove: async (ref) => (ref === CHATGPT_HINT ? void (await forgetHint()) : keys.remove(ref)),
    /** Forgets what the app keeps itself, whatever the key manager says. The number of entries that are still in there. */
    async forgetFiles() {
      const done = await Promise.allSettled([searchApis().forgetAll(), forgetHint()])
      for (const { reason } of done) if (reason) throw reason
      return done.reduce((sum, { value }) => sum + value, 0)
    },
  }
}
