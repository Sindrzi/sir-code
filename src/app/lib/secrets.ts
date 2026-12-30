// The person's secrets, for the form in a chat and the Secrets page. A value is
// only ever in the state of the open form or row: these calls go around React
// Query, which would keep what was sent and what came back.

import { useQuery } from '@tanstack/react-query'

import type { Secret, SecretFields, SecretList, SecretRequest, SecretScope } from '../../shared/secrets'
import { api, ApiError } from './api'
import { platform, type Platform } from './platform'

/** What is there, never with values. Without a project: everything. */
export const useSecrets = (projectId?: string, enabled = true) =>
  useQuery({ queryKey: ['secrets', projectId ?? ''], queryFn: () => api<SecretList>(`/secrets${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`), staleTime: 0, retry: false, enabled })

const post = <T>(path: string, json: object) => api<T>(`/secrets${path}`, { method: 'POST', json })
const at = (id: string) => `/${encodeURIComponent(id)}`

export type NewSecret = SecretFields & { scopeId: string; value: string; pin?: string; requestId?: string }
export const addSecret = (item: NewSecret) => post<{ item: Secret }>('', item)
export const declineSecret = (requestId: string) => post<{ ok: true }>('/decline', { requestId })
export const revealSecret = (id: string, token: string) => post<{ value: string }>(`${at(id)}/reveal`, { token })
export const deleteSecret = (id: string, token: string) => post<{ ok: true }>(`${at(id)}/delete`, { token })
export const forgetOldValues = (token: string) => post<{ ok: true }>('/forget', { token })
export const resetSecrets = () => post<{ ok: true }>('/reset', {})
export const changeSecret = (id: string, token: string, changes: Partial<SecretFields> & { scopeId?: string; value?: string }) =>
  api<{ item: Secret }>(`/secrets${at(id)}`, { method: 'PATCH', json: { ...changes, token } })

// --- What the form holds besides the value --------------------------------

/** The fields as typed. `place` is "all", "project:<id>" or "chat:<id>". */
export type SecretDraft = Omit<SecretFields, 'scope'> & { place: string }

export const placeKey = (scope: SecretScope, scopeId: string): string => (scope === 'all' ? 'all' : `${scope}:${scopeId}`)
export function placeOf(key: string): { scope: SecretScope; scopeId: string } {
  const split = key.indexOf(':')
  return split < 0 ? { scope: 'all', scopeId: '' } : { scope: key.slice(0, split) as SecretScope, scopeId: key.slice(split + 1) }
}

export const emptyDraft = (place: string): SecretDraft => ({ name: '', label: '', kind: 'bearer', host: '', header: 'Authorization', prefix: 'Bearer', username: '', env: true, withoutAsking: false, note: '', place })
export const draftOf = (secret: Secret): SecretDraft => {
  const { name, label, kind, host, header, prefix, username, env, withoutAsking, note, scope, scopeId } = secret
  return { ...emptyDraft(placeKey(scope, scopeId)), name, label, kind, host, username, env, withoutAsking, note, ...(kind === 'bearer' ? { header, prefix } : {}) }
}
/** What the agent suggested. The switches are the person's alone. */
export const draftFor = (request: SecretRequest): SecretDraft => {
  const { name, label, kind, host, header, prefix, username, note, scope, projectId, conversationId } = request
  const place = scope === 'project' && projectId ? placeKey('project', projectId) : scope === 'all' ? 'all' : placeKey('chat', conversationId)
  return { ...emptyDraft(place), name, label, kind, host, username, note, ...(kind === 'bearer' ? { header, prefix } : {}) }
}
export const fieldsOf = ({ place, ...draft }: SecretDraft): SecretFields & { scopeId: string } => ({ ...draft, ...placeOf(place) })

// --- The PIN --------------------------------------------------------------

/** Where a phone keeps the PIN: in its own key store, behind its lock. */
const PIN = 'secrets-pin'
export const keepPin = async (pin: string, on: Platform = platform()): Promise<void> => {
  if (on.phone) await on.keys.set(PIN, pin).catch(() => {})
}
export const forgetPin = async (on: Platform = platform()): Promise<void> => {
  if (on.phone) await on.keys.remove(PIN).catch(() => {})
}

export type Unlock = (pin: string) => Promise<{ token: string; until: number }>
const unlockSecrets: Unlock = (pin) => post('/unlock', { pin })

/**
 * Gets a token for what needs the PIN, and keeps it in memory while the page is
 * open. `ask` shows the PIN dialog and gives `null` when it was closed. The
 * computer checks the PIN each time; a phone only saves the typing of it.
 */
export function createLock(ask: (tryPin: (pin: string) => Promise<void>) => Promise<boolean>, unlock: Unlock = unlockSecrets, on: () => Platform = platform) {
  let token: string | null = null
  const open = async (): Promise<boolean> => {
    const device = on()
    const saved = device.phone ? await device.keys.get(PIN).catch(() => null) : null
    if (saved) {
      if (!(await device.confirmPerson('Open your secrets'))) return false
      try {
        token = (await unlock(saved)).token
        return true
      } catch (error) {
        // Changed on the computer since; anything else is said to the person.
        if (!(error instanceof ApiError && (error.code === 'pin' || error.code === 'no_pin'))) throw error
        await forgetPin(device)
      }
    }
    return ask(async (pin) => {
      token = (await unlock(pin)).token
      await keepPin(pin, device)
    })
  }
  return {
    /** Runs `act` with a token; false when the person gave up. */
    async with(act: (token: string) => Promise<void>): Promise<boolean> {
      for (let again = true; ; again = false) {
        if (!token && !(await open())) return false
        try {
          await act(token!)
          return true
        } catch (error) {
          // The five minutes are over, or the app was started again.
          if (!(error instanceof ApiError && error.code === 'locked')) throw error
          token = null
          if (!again) throw error
        }
      }
    },
    close: () => void (token = null),
  }
}

// --- Showing and copying ---------------------------------------------------

export const SHOWN_MS = 30_000
export const COPIED_MS = 60_000

type Board = Pick<Clipboard, 'readText' | 'writeText'>

/**
 * Copies a value and takes it out of the clipboard a minute later, unless
 * something else was copied since. Reading needs the window in front, so
 * behind another one it waits for its return.
 */
export async function copyForAMinute(value: string, board: Board = navigator.clipboard, after = COPIED_MS): Promise<void> {
  await board.writeText(value)
  const clear = async () => {
    if (typeof document !== 'undefined' && !document.hasFocus()) {
      window.addEventListener('focus', () => void clear(), { once: true })
      return
    }
    try {
      if ((await board.readText()) === value) await board.writeText('')
    } catch {
      // Not allowed to look: what is there may be something else, so it stays.
    }
  }
  setTimeout(() => void clear(), after)
}
