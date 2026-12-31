// The folder of each chat (shared/chatPlace.ts), which the desktop service has.

import type { Env } from './env'
import { callService } from './service'

const ask = async (env: Env, action: 'forget' | 'copy', json: unknown): Promise<{ copied?: boolean }> => {
  try {
    const response = await callService(env, `/chats/${action}`, { json, signal: AbortSignal.timeout(30_000) })
    return response.ok ? ((await response.json()) as { copied?: boolean }) : {}
  } catch {
    // Without the desktop app there is nothing to reach.
    return {}
  }
}

/** Deletes the folders of chats that are gone: what was attached there and what their tools made. */
export const forgetChatFiles = async (env: Env, chats: string[]): Promise<void> => void (chats.length && (await ask(env, 'forget', { chats })))

/** Gives a copied chat its own files, so deleting the first one takes none from it. */
export const copyChatFiles = async (env: Env, from: string, to: string): Promise<boolean> => (await ask(env, 'copy', { from, to })).copied === true
