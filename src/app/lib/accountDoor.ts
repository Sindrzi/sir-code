// Who deals with the account: the desktop app, or on a phone the phone itself
// (remote/cloud.ts). The screens for it are the same.

import { desktop, type SyncStatus } from './desktop'

export type AccountDoor = {
  act: <Answer = SyncStatus>(action: string, value?: unknown) => Promise<Answer>
  onChange: (listener: (status: SyncStatus) => void) => () => void
}

let phones: AccountDoor | null = null
export const setAccountDoor = (door: AccountDoor): void => void (phones = door)
export const accountDoor = (): AccountDoor | null => desktop()?.sync ?? phones
