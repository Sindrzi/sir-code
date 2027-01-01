// Calls by which one chat gives work or a folder to another.

import { DEFAULT_APPROVALS, isApprovalMode, type ApprovalMode } from '../shared/config'
import { listAgents, resolveAddress } from './agentMessages'
import { kindOf } from './chatTools'
import { MODES, placeOf, reaches, WIDTH } from './reach'
import { folderOf } from './schedules'

export type Reach = {
  conversationId: string
  /** Where the calling chat works; null for the whole computer. */
  folder: string | null
  approvals: ApprovalMode
  /** In Chat mode, which reaches nothing but its own files. */
  chatOnly: boolean
  /** A scheduled task started this reply, so nobody is there to ask. */
  unattended: boolean
}

type Row = { id: string; title: string; project_id: string | null; workdir: string | null; approvals: string; kind: string }

/**
 * Looks at a call that gives work or a folder to a chat. Null when that chat
 * reaches no further than this one; otherwise the lines for the approval card,
 * also in Auto, or a refusal when nobody is there.
 */
export async function checkReach(db: D1Database, owner: string, from: Reach, name: string, input: unknown): Promise<{ refusal: string } | { detail: string } | null> {
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const text = (key: string) => (typeof value[key] === 'string' ? value[key].trim() : '')
  let target = ''
  if (name === 'start_chat') target = text('id')
  else if (name === 'update_chat' && value.projectId !== undefined) target = text('id')
  else if (name === 'send_message') {
    const agents = await listAgents(db, owner, { kind: 'chat', conversationId: from.conversationId })
    const self = agents.find((agent) => agent.id === from.conversationId)
    const found = self && resolveAddress(String(value.to ?? ''), self, agents)
    // Its own helpers work in this chat's folder.
    if (found && !('error' in found) && found.kind === 'chat') target = found.id
  }
  if (!target) return null
  const row = await db.prepare(`SELECT id, title, project_id, workdir, approvals, kind FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, target).first<Row>()
  if (!row) return null
  const moves = name === 'update_chat'
  const project = moves ? text('projectId') : row.project_id
  // A chat whose project is gone works on the whole computer.
  const folder = (await folderOf(db, owner, { projectId: project && project !== 'none' ? project : null, workdir: row.workdir?.trim() || null })) ?? null
  const mode = isApprovalMode(row.approvals) ? row.approvals : DEFAULT_APPROVALS
  // A move gives a folder, not work, and this chat has its own mode already.
  // A chat in Chat mode reaches nothing but its own files, so less than any other.
  const narrow = kindOf(row.kind) === 'chat'
  if ((narrow || (!from.chatOnly && reaches(from.folder, folder))) && (moves || WIDTH[mode] <= WIDTH[from.approvals])) return null
  if (from.unattended && from.approvals !== 'all') return { refusal: `“${row.title}” ${moves ? 'would then reach' : 'reaches'} further than this chat, which needs the person's permission, and a scheduled task started this reply. Tell them what you suggest instead.` }
  return { detail: [`“${row.title}” ${MODES[mode]}`, narrow ? 'Works with its own files only' : placeOf(folder), text('content') || text('message')].filter(Boolean).join('\n') }
}
