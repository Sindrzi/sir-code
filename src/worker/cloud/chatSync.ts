// Keeps the chats of the agent in the cloud the same as those of the account,
// which the person's computers write (electron/sync). To the account the agent
// is one more device, and the rounds are the computers' own.

import { localChats } from '../../../electron/sync/chats.mjs'
import { syncRound } from '../../../electron/sync/engine.mjs'
import { sealWith } from '../../../electron/sync/seal.mjs'
import { sirCodeStore } from '../../../electron/sync/sirCodeStore.mjs'
import { MAX_CLOUD_CHAT_FILE } from '../../shared/chatFile'
import type { Account } from './account'

/** A chat that comes here is written row by row, and the day has 100,000 rows for everyone. The newest come first. */
const CHATS_A_ROUND = 60
const PLACE = 'account'

type Options = {
  account(): DurableObjectStub<Account>
  /** One request to the app here. */
  ask(path: string, init?: RequestInit): Promise<Response>
  /** How long a look at the account is good for, in ms. */
  every(): number
}
type Entry = { name: string; etag: string }

const age = ({ etag }: Entry) => Number(etag.replaceAll('"', '')) || 0

export function createChatSync({ account, ask, every }: Options) {
  const store = sirCodeStore({ base: 'https://account.internal/v1', where: 'Your account', request: (url: string, init: RequestInit) => account().chats(new Request(url, init)) })
  const chats = localChats((path: string, init?: RequestInit) => ask(`/api${path}`, init))
  let last = 0
  let running = false
  let dirty = true
  let known = ''

  async function run(): Promise<void> {
    if (running) return
    running = true
    last = Date.now()
    try {
      const there: Entry[] = [...(await store.list())].sort((a, b) => age(b) - age(a))
      const now = there.map(({ etag }) => etag).join()
      if (!dirty && now === known) return
      dirty = false
      let taken = 0
      const made = await syncRound({
        chats,
        seal: sealWith(Buffer.from(await account().chatKey(), 'base64url'), MAX_CLOUD_CHAT_FILE + 10_000),
        place: PLACE,
        device: 'the phone',
        signal: undefined,
        store: {
          ...store,
          list: async () => there,
          get(name: string) {
            if (++taken > CHATS_A_ROUND) throw Object.assign(new Error('The rest comes with the next round.'), { offline: true })
            return store.get(name)
          },
        },
      })
      // What was written here has a new etag there, which the next look must not take for news.
      if (made.waiting) dirty = true
      known = made.sent || made.removed ? '' : now
    } catch (error) {
      dirty = true
      if (!(error as { offline?: boolean }).offline) console.error('Could not keep the chats the same:', error instanceof Error ? error.message : 'failed')
    } finally {
      running = false
    }
  }

  return {
    run,
    /** Something in the chats here may be new. */
    changed: () => void (dirty = true),
    due: () => Date.now() - last > every(),
  }
}
