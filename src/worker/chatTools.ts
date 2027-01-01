// The tools that need no computer: those of a chat in Chat mode, on the
// computer and in the cloud.

import { FILE_TOOLS, PICTURE_TOOLS } from '../shared/chatToolNames'
import type { ChatKind } from '../shared/types'
import type { Env } from './env'
import { cloudDefs } from './cloudDefs'
import { ALL_TOOLS } from './tools'

/** Commands, programs, windows, keys, waits and schedules. tests/cloudTools.test.ts lists what is left. */
const NOT_IN_CHAT = /^(?:run_command|write_env_file|list_secrets|request_secret|git|port_check|wait_for_http|wait_for|system_info|notify|open_path|process_list|voice_settings)$|^(?:terminal|web|browser|preview|artifact|clipboard|computer|screen|window|mouse|keyboard|image)_|own_tool|schedule/

/** Without what only a computer can do with pictures and sound. */
export const ANYWHERE: ReadonlySet<string> = new Set([...FILE_TOOLS, ...ALL_TOOLS.map((tool) => tool.function.name).filter((name) => !FILE_TOOLS.includes(name) && !NOT_IN_CHAT.test(name))])

/** The cloud has the phone to run programs on, and services that read pictures. */
export const CLOUD_TOOLS: ReadonlySet<string> = new Set([...ANYWHERE, ...cloudDefs().map((tool) => tool.function.name)])

export const CHAT_TOOLS: ReadonlySet<string> = new Set([...ANYWHERE, ...PICTURE_TOOLS, 'voice_settings'])

export const kindOf = (value: unknown): ChatKind => (value === 'chat' ? 'chat' : 'code')

/**
 * The app as a chat of this kind has it. In Chat mode there are only the tools
 * above, and files only in the chat's own folder. In the cloud every chat is
 * like that already.
 */
export function envFor(env: Env, kind: unknown, chat: string): Env {
  if (env.CLOUD) return env
  const { TOOLS: _tools, OWN_FILES: _own, ...whole } = env
  return kindOf(kind) === 'chat' ? { ...whole, TOOLS: CHAT_TOOLS, OWN_FILES: chat } : whole
}

/** The kind of a saved chat; a chat that is gone gets the narrow one. */
export async function kindOfChat(db: D1Database, owner: string, conversationId: string): Promise<ChatKind> {
  const row = await db.prepare(`SELECT kind FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, conversationId).first<{ kind: string }>()
  return row ? kindOf(row.kind) : 'chat'
}

