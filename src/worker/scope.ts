// Whose state the running code sees. On the computer the app has one person,
// and what a module keeps in memory is theirs. In the cloud several accounts
// can share one process, so each piece of work runs in its account's scope, and
// the promises and timers it starts stay in it. One gap: the runtime calls a
// response stream's `pull` and `cancel` outside every scope, so those must not
// touch scoped state.

import { AsyncLocalStorage } from 'node:async_hooks'

/** The object itself is the account's identity here, not its id. */
export type Scope = { readonly id: string }

const storage = new AsyncLocalStorage<Scope>()

export const currentScope = (): Scope | null => storage.getStore() ?? null

export const runInScope = <T>(scope: Scope, work: () => T): T => storage.run(scope, work)

let required = false
/** From now on state outside every scope is refused. For the cloud, where it would be shared by strangers. */
export const requireScopes = () => void (required = true)

/** A single value per scope, for what would be a module's `let`. Made on first use, like `scoped`. */
export function scopedValue<T>(make: () => T): { get(): T; set(value: T): void } {
  // Weak, so a scope that goes away takes its state with it.
  const values = new WeakMap<Scope, { value: T }>()
  const outside: Scope = { id: '' }
  const here = () => {
    const scope = currentScope()
    if (!scope && required) throw new Error('State of an account was used outside its scope.')
    return scope ?? outside
  }
  return {
    get() {
      let kept = values.get(here())
      if (!kept) values.set(here(), (kept = { value: make() }))
      return kept.value
    },
    set: (value) => void values.set(here(), { value }),
  }
}

/** One value per scope, made on first use. Outside every scope: one shared value, as on the computer. */
export function scoped<T extends object>(make: () => T): T {
  const { get } = scopedValue(make)
  return new Proxy({} as T, {
    get(_, key) {
      const value = get()
      const found = Reflect.get(value, key, value)
      // Map and Set refuse a proxy as `this`.
      return typeof found === 'function' ? found.bind(value) : found
    },
    set: (_, key, next) => Reflect.set(get(), key, next),
    has: (_, key) => Reflect.has(get(), key),
    deleteProperty: (_, key) => Reflect.deleteProperty(get(), key),
    ownKeys: () => Reflect.ownKeys(get()),
    getOwnPropertyDescriptor: (_, key) => Reflect.getOwnPropertyDescriptor(get(), key),
  })
}
