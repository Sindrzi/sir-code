// The system's own key manager, as the desktop service, the Worker and
// Settings speak of it.

export type KeyStoreKind = 'windows' | 'macos' | 'linux' | 'cloud' | 'phone' | 'none'
/** Where keys go. With a `reason` they cannot go there now; with kind 'none' there is no such place. */
export type KeyStoreStatus = { kind: KeyStoreKind; reason?: string }

/**
 * What Settings shows: `left` keys are still in the app's database, `kept` are
 * in the key manager, `gone` should be there and are not, and `leaving` were
 * deleted here but could not be deleted there yet.
 */
export type KeysPlace = KeyStoreStatus & { left: number; kept: number; gone?: number; leaving?: number }

export const STORE_NAME: Record<KeyStoreKind, string> = {
  windows: 'Credential Manager',
  macos: 'Keychain',
  linux: "this system's keyring",
  cloud: 'Sir Code’s service',
  phone: 'this phone',
  none: "the system's key manager",
}

/** What a person should know before they give a key to the agent in the cloud. */
export const KEYS_IN_CLOUD = 'Sir Code’s service keeps your keys encrypted. It uses them and can read your chats, because the agent works there.'

/** The same on a phone that works by itself. */
export const KEYS_IN_PHONE = 'Your keys are kept encrypted on this phone. They go only to the provider they belong to.'

/** Why a request to the key manager failed. Only the code goes over the private channel. */
export type KeyStoreCode = 'browser' | 'missing' | 'forgets' | 'broken' | 'closed' | 'waiting' | 'busy' | 'failed' | 'damaged' | 'offline'
/** No key manager can be reached, now or perhaps ever, and no window of the system would help. */
export const isGone = (code: KeyStoreCode | undefined): boolean => code === 'missing' || code === 'forgets' || code === 'broken'

export function storeReason(code: KeyStoreCode, kind: KeyStoreKind = 'none'): string {
  const name = STORE_NAME[kind]
  const Name = name[0].toUpperCase() + name.slice(1)
  switch (code) {
    case 'browser':
      return "The browser version cannot use the system's key manager. Open the Sir Code app for this."
    case 'missing':
      return 'This system has no key manager that runs, such as GNOME Keyring or KWallet. Set one up and start Sir Code again.'
    case 'forgets':
      return "This system's default keyring keeps keys only until you sign out. Make one that stays the default, for example “Login” in Passwords and Keys, and try again."
    case 'broken':
      return "Sir Code could not load the part that talks to the system's key manager. Install Sir Code again."
    case 'closed':
      return `${Name} is locked or did not allow it. Unlock it and try again.`
    case 'waiting':
      return "The system's key manager did not answer in time. It may be waiting for you: look for its window, unlock it and try again."
    case 'busy':
      return 'The keys are being moved right now. Wait a moment and try again.'
    case 'damaged':
      return `A key in ${name} cannot be read. Remove that connection and add it again.`
    case 'failed':
      return `${Name} did not take the request. Try again.`
    case 'offline':
      return 'The Sir Code app does not answer. Open it and try again.'
  }
}

/** What is said when deleted keys are still in the key manager. */
export const leftText = (count: number, kind: KeyStoreKind): string =>
  `${count === 1 ? '1 deleted entry is' : `${count} deleted entries are`} still in ${STORE_NAME[kind]}, under “Sir Code”. Sir Code deletes ${count === 1 ? 'it' : 'them'} when it can.`

/** The name of an entry, as the person sees it in the system's window: the connection and its id. The ids of the Worker's own begin with that of its database. */
export const keyRef = (name: string, id: string): string =>
  `${name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 80) || 'Key'} (${id})`

/** Stands for the desktop app's hint for the next sign-in with ChatGPT; only the app knows its entry. */
export const CHATGPT_HINT = 'ChatGPT (sign-in page)'
