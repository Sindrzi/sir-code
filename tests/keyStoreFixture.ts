// A stand-in for @napi-rs/keyring, with what can go wrong with a real one. No
// test writes into the key manager of the machine it runs on.

/** Credential Manager's limit for one entry, counted in UTF-16 like there. */
const WINDOWS_BYTES = 2_560

const failure = (code: string) => Object.assign(new Error(`the system said ${code}`), { code })

export function standInKeyring({ limit = Infinity }: { limit?: number } = {}) {
  const entries = new Map<string, string>()
  const during = async <T>(what: 'get' | 'set' | 'delete', account: string, work: () => T): Promise<T> => {
    state.most = Math.max(state.most, ++state.open)
    try {
      await state.gate
      await state.before?.(what, account)
      return work()
    } finally {
      state.open--
    }
  }
  const state = {
    entries,
    /** Accounts of every write and delete, in their order. */
    log: [] as string[],
    /** Locked, or refused by the person. What is not there is still said to be missing, like the real one does. */
    locked: false,
    /** No Secret Service runs. */
    missing: false,
    /** The system says yes to a write and keeps something else. */
    forgets: false,
    /** Writes that work until everything fails, as when the app is ended in between. */
    writesLeft: Infinity,
    /** Holds every request until it resolves. */
    gate: null as Promise<void> | null,
    /** Called before each request: it can refuse one by throwing, or hold it back. */
    before: null as ((what: 'get' | 'set' | 'delete', account: string) => void | Promise<void>) | null,
    /** Requests that are open now, and the most there were at once. */
    open: 0,
    most: 0,
    options: [] as unknown[],
    accounts: () => [...entries.keys()].sort(),
    module: {
      AsyncEntry: class {
        constructor(
          readonly service: string,
          readonly account: string,
          options?: unknown,
        ) {
          state.options.push(options)
          if (state.missing) throw failure('PlatformFailure')
          if (service !== 'Sir Code') throw new Error(`a service of its own: ${service}`)
        }
        getPassword() {
          return during('get', this.account, () => {
            if (state.locked && entries.has(this.account)) throw failure('NoStorageAccess')
            return entries.get(this.account) ?? null
          })
        }
        setPassword(text: string) {
          return during('set', this.account, () => {
            if (state.locked) throw failure('NoStorageAccess')
            if (text.length * 2 > limit) throw failure('TooLong')
            if (state.writesLeft-- <= 0) throw failure('PlatformFailure')
            state.log.push(`set ${this.account}`)
            entries.set(this.account, state.forgets ? 'something else' : text)
          })
        }
        deletePassword() {
          return during('delete', this.account, () => {
            if (state.locked && entries.has(this.account)) throw failure('NoStorageAccess')
            state.log.push(`delete ${this.account}`)
            return entries.delete(this.account)
          })
        }
      },
      async findCredentialsAsync() {
        if (state.locked) throw failure('GenericFailure')
        return [...entries].map(([account, password]) => ({ account, password }))
      },
    },
  }
  return state
}
export const windowsKeyring = () => standInKeyring({ limit: WINDOWS_BYTES })
