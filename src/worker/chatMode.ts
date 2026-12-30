// The permission mode of a chat that exists: changed by the person at any time,
// also while a reply or a helper works.

import { worksAlone } from '../shared/config'
import { pause, replies, type ChosenMode } from './replyRegistry'
import type { SecretCheck } from './secrets'
import { callService, type ServiceEnv } from './service'

/** A write that takes this long belongs to a request that was cut off. */
const STALE = 5_000

const settled = async (chosen: ChosenMode) => {
  while (chosen.saving && Date.now() - chosen.saving < STALE) await pause(5)
}

/** What a chat opened by itself outside its folder is not shown any longer. The service drops it too at the chat's next call, and when it stops. */
const endPreviews = (env: ServiceEnv, chat: string) =>
  callService(env, '/previews/end', { json: { chat }, signal: AbortSignal.timeout(3_000) }).catch(() => null)

/**
 * Writes what was chosen last to the chat and its helpers. One at a time per
 * chat, so an older choice never lands on top of a newer one.
 */
export async function saveMode(env: ServiceEnv, db: D1Database, owner: string, conversationId: string): Promise<void> {
  const chosen = replies.modeOf(conversationId)
  await settled(chosen)
  if (!chosen.unsaved) return
  chosen.saving = Date.now()
  let leftAuto = false
  try {
    while (chosen.unsaved) {
      const writing: NonNullable<ChosenMode['unsaved']> = chosen.unsaved
      const { chat, helpers } = writing
      const before = await db.prepare(`SELECT approvals FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<{ approvals: string }>()
      leftAuto ||= worksAlone(before?.approvals) && !worksAlone(chat)
      await db.batch([
        chat === 'not-auto'
          ? db.prepare(`UPDATE conversations SET approvals = 'ask' WHERE owner_sub = ? AND id = ? AND approvals IN ('auto', 'all')`).bind(owner, conversationId)
          : db.prepare(`UPDATE conversations SET approvals = ? WHERE owner_sub = ? AND id = ?`).bind(chat, owner, conversationId),
        // One that plans stays in Plan: its work was given to it as such.
        ...(helpers ? [db.prepare(`UPDATE subagents SET approvals = ? WHERE owner_sub = ? AND conversation_id = ? AND approvals <> 'plan'`).bind(helpers, owner, conversationId)] : []),
      ])
      // Chosen again meanwhile: that is written next.
      if (chosen.unsaved === writing) chosen.unsaved = null
    }
  } finally {
    chosen.saving = 0
  }
  if (leftAuto) await endPreviews(env, conversationId)
}

/** Waits until a choice made before now is saved, so what is read next has it. */
export const modeSaved = (conversationId: string): Promise<void> => settled(replies.modeOf(conversationId))

/** Why Auto asks about a call all the same, and where that is changed. One line for the card. */
export function whyInAuto(call: { name: string; secrets: SecretCheck | null; making?: boolean; testing?: boolean; scheduling?: boolean; reaching?: boolean }): string {
  const { name, secrets } = call
  const because = secrets?.keys
    ? 'this could reach the folder with Sir Code’s own keys. That is asked in every mode.'
    : call.making
      ? 'this makes, changes or deletes a tool of your own. That is asked in every mode.'
      : name === 'write_env_file' && secrets?.ask
        ? 'this writes a secret into a file in plain text. That is asked in every mode.'
        : secrets?.ask
          ? 'a secret here is not marked for use without asking. Change it in Settings → Secrets.'
          : call.scheduling
            ? 'this scheduled task would run later without you, or reaches further than this chat. That is asked in every mode.'
            : call.reaching
              ? 'this chat would reach further than it can by itself. That is asked in every mode.'
              : call.testing
                ? 'this tries out a tool that can change something. That is asked in every mode.'
                : 'a rule of yours asks about this, or could be about it. Change it in Settings → Security.'
  return `Guarded mode is on, but ${because}`
}

/** The same for a path outside the chat's folder. */
export const OUTSIDE_IN_AUTO = 'Guarded mode is on, but this path is outside the chat’s folder, in a .sircode folder or where Sir Code keeps its own data. That is asked in every mode.'
