// The app was called Quill. Settings saved under that name move to the new
// prefix once, so an update keeps the person's theme, queues and layout.

const LEGACY = /^quill([.:])/

type KeyStore = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>

/** Moves quill.* and quill:* keys to sircode.* and sircode:*; returns how many were copied. */
export function migrateLegacyStorage(storage: KeyStore): number {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key && LEGACY.test(key)) keys.push(key)
  }
  let copied = 0
  for (const key of keys) {
    const next = key.replace(LEGACY, 'sircode$1')
    const value = storage.getItem(key)
    if (storage.getItem(next) === null && value !== null) {
      storage.setItem(next, value)
      copied++
    }
    storage.removeItem(key)
  }
  return copied
}
