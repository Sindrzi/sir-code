// Finding what an @ mention points at: chats and earlier attachments in the
// database, files and artifacts through the desktop service. Everything is
// owner-scoped, and the service checks every path again.

import type { InputImage, MessageAttachment } from '../shared/types'
import { parseMentions, type Mention, type MentionPreview } from '../shared/mentions'
import type { Env } from './env'
import { mentionNote, type ResolvedMention } from './mentions'
import { callService } from './service'

const NOT_BROUGHT = 'its file did not come with the imported chat.'
const OFFLINE = 'the local file service is not running, so files cannot be reached.'
/** More than this in one message is a list, not something to read at once. */
const MAX_MENTIONS = 20
const MAX_PICTURES = 6
/** The longest picture that is sent, as a data URL: 10 MB, as in electron/mentions.mjs. */
const MAX_IMAGE = Math.ceil((10 * 1024 * 1024 * 4) / 3) + 40

export type MentionContext = {
  conversationId: string
  /** The folder the chat works in; null means the workspace. */
  folder: string | null
}

type ServiceFile = Partial<MentionPreview> & { dataUrl?: string; error?: string }

/** Asks the desktop service; an unreachable service is an answer like any other. */
export async function askService<T extends { error?: string }>(env: Env, body: Record<string, unknown>, timeout = 10_000): Promise<T | { error: string }> {
  try {
    const response = await callService(env, '/mentions', {
      json: body,
      signal: AbortSignal.timeout(timeout),
    })
    return (await response.json()) as T
  } catch {
    return { error: OFFLINE }
  }
}

/** A chat's own folder, else its project's, else null for the workspace. */
export async function chatFolderOf(db: D1Database, owner: string, conversationId: string): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT c.workdir, c.kind, p.path FROM conversations c LEFT JOIN projects p ON p.id = c.project_id AND p.owner_sub = c.owner_sub
       WHERE c.owner_sub = ? AND c.id = ?`,
    )
    .bind(owner, conversationId)
    .first<{ workdir: string | null; kind: string; path: string | null }>()
  if (row?.kind === 'chat') return null
  return row?.workdir?.trim() || row?.path?.trim() || null
}

/** A file that came with a message: kept on disk, or written into its text. */
export type KeptAttachment = { name: string; ref: string } | { name: string; n: number; path: string } | { name: string; n: number; inline: string }

const ATTACHED = /^(?:Attached file: (.+) \([\d.,]+ (?:B|KB|MB)\)\n```\n|Added to the workspace: (.+?)(?: \([^()\n]*\))?(?=\n|(?![\s\S])))/gm
/** Where a file written into a message ends: the next one follows, or nothing does. */
const FILE_END = /\n```(?=\n\n(?:Attached |Added to the workspace: )|\s*(?![\s\S]))/g

/** The files written into a text or copied to the workspace, in order. The text is read once. */
function writtenFiles(text: string): ({ name: string; inline: string } | { path: string })[] {
  const ends = text.includes('Attached file: ') ? [...text.matchAll(FILE_END)].map((match) => match.index) : []
  const files: ReturnType<typeof writtenFiles> = []
  let next = 0
  ATTACHED.lastIndex = 0
  for (let match = ATTACHED.exec(text); match; match = ATTACHED.exec(text)) {
    if (match[2]) {
      files.push({ path: match[2] })
      continue
    }
    const start = match.index + match[0].length
    while (next < ends.length && ends[next] < start) next++
    if (next < ends.length) {
      files.push({ name: match[1], inline: text.slice(start, ends[next]) })
      ATTACHED.lastIndex = ends[next] + 4
    }
  }
  return files
}

/** The files that travelled with one message, in order. */
export function attachmentsOf(row: { role: string; content: string; steps?: string | null }): KeptAttachment[] {
  if (row.role !== 'user') {
    let steps: unknown
    try {
      steps = JSON.parse(row.steps || '[]')
    } catch {
      return []
    }
    const all = (Array.isArray(steps) ? steps : []).flatMap((step) => ((step as { tool?: { attachments?: MessageAttachment[] } })?.tool?.attachments ?? []))
    const unique = [...new Map(all.filter((item) => item && typeof item.path === 'string').map((item) => [item.url, item])).values()]
    return unique.map((item, n) => ({ name: item.name, n, path: item.path }))
  }
  const kept = new Map(
    parseMentions(row.content)
      .filter((mention) => mention.kind === 'attachment' && /[\\/]/.test(mention.ref))
      .map((mention) => [mention.ref, { name: mention.label, ref: mention.ref }] as const),
  )
  const written = writtenFiles(row.content).map((file, n) => ('inline' in file ? { ...file, n } : { name: file.path.split('/').pop() || file.path, n, path: file.path }))
  return [...kept.values(), ...written]
}

const looksLocal = (ref: string) => ref.startsWith('local-')
/** The names an import gives what its messages mention: a picture it kept, and a file that did not come. */
export const KEPT_REF = 'local-kept-'
export const GONE_REF = 'local-gone-'

/** A picture an imported chat brought along, as a data URL. */
export async function keptPicture(db: D1Database, owner: string, conversationId: string, pictureId: string): Promise<string | null> {
  const parts = await db
    .prepare(`SELECT media_type, data FROM chat_pictures WHERE owner_sub = ? AND conversation_id = ? AND picture_id = ? ORDER BY part ASC`)
    .bind(owner, conversationId, pictureId)
    .all<{ media_type: string; data: string }>()
  const [first] = parts.results
  return first ? `data:${first.media_type};base64,${parts.results.map((part) => part.data).join('')}` : null
}

/** Opens a mention: its content for the model, or what the app needs to show it. */
export async function openMention(
  env: Env,
  db: D1Database,
  owner: string,
  context: MentionContext,
  mention: Pick<Mention, 'kind' | 'ref' | 'label'>,
  want: { content?: boolean; image?: boolean } = {},
): Promise<ServiceFile> {
  const read = (body: Record<string, unknown>) => askService<ServiceFile>(env, { action: 'read', ...want, chat: context.conversationId, ...body })
  if (mention.kind === 'artifact') return read({ kind: 'artifact', path: mention.ref, root: context.folder })
  if (mention.kind !== 'attachment') return read({ kind: 'file', path: mention.ref, root: context.folder, everywhere: true })
  if (/[\\/]/.test(mention.ref)) return read({ kind: 'attachment', path: mention.ref })
  const [, messageId, n] = /^([\w-]+)\.(\d+)$/.exec(mention.ref) ?? []
  if (!messageId) return { error: 'its file was not kept.' }
  const row = await db
    .prepare(
      `SELECT m.role, m.content, m.conversation_id, a.steps, m.created_at < c.imported_at AS imported FROM messages m
       LEFT JOIN conversations c ON c.id = m.conversation_id
       LEFT JOIN message_activity a ON a.message_id = m.id AND a.owner_sub = m.owner_sub
       WHERE m.owner_sub = ? AND m.id = ?`,
    )
    .bind(owner, messageId)
    .first<{ role: string; content: string; conversation_id: string; steps: string | null; imported: number }>()
  const item = row ? attachmentsOf(row).find((entry) => 'n' in entry && entry.n === Number(n)) : undefined
  if (!row || !item) return { error: 'the message it came with was deleted.' }
  if ('inline' in item) return { type: 'text', name: item.name, bytes: new TextEncoder().encode(item.inline).length, content: item.inline, truncated: false }
  // A path in an imported chat is one of another computer.
  if (row.imported) return { error: NOT_BROUGHT }
  if ('ref' in item) return { error: 'its file was not kept.' }
  // The person's own files were copied to the workspace; the agent's live in
  // the folder its chat worked in.
  const folder = row.role === 'user' ? null : await chatFolderOf(db, owner, row.conversation_id)
  const from = { kind: 'file', path: item.path, chat: row.conversation_id }
  const found = await read({ ...from, root: folder })
  return found.error && folder ? { ...(await read(from)) } : found
}

/**
 * Everything a message mentions, ready for the model: the note to append to
 * its text and the pictures to show with it. Never throws: a mention that
 * cannot be read becomes a line in the note.
 */
export async function expandMentions(
  env: Env,
  db: D1Database,
  owner: string,
  input: MentionContext & {
    text: string
    /** Pictures already sent with the message, so none is attached twice. */
    images?: InputImage[]
    seesImages: boolean
    maxChars?: number
  },
): Promise<{ note: string; images: InputImage[] }> {
  const sent = new Set((input.images ?? []).map((image) => image.name))
  const mentions = [...new Map(parseMentions(input.text).map((mention) => [`${mention.kind}:${mention.ref}`, mention])).values()].slice(0, MAX_MENTIONS)
  if (!mentions.length) return { note: '', images: [] }
  const images: InputImage[] = []
  let pictures = 0
  const resolved = await Promise.all(
    mentions.map(async (mention): Promise<{ item: ResolvedMention; image?: InputImage } | null> => {
      const missing = (reason: string) => ({ item: { type: 'missing' as const, mention, reason } })
      try {
        if (mention.kind === 'chat') {
          const chat = await db.prepare(`SELECT title FROM conversations WHERE owner_sub = ? AND id = ?`).bind(owner, mention.ref).first<{ title: string }>()
          return chat ? { item: { type: 'chat', mention, title: chat.title } } : missing('that chat was deleted.')
        }
        // What an import kept is shown like any earlier picture of the chat, and what it could not keep is named.
        if (mention.kind === 'attachment' && mention.ref.startsWith(GONE_REF)) return missing(NOT_BROUGHT)
        if (mention.kind === 'attachment' && mention.ref.startsWith(KEPT_REF)) {
          if (!input.seesImages) return missing('this model cannot see pictures.')
          if (pictures++ >= MAX_PICTURES) return missing(`only ${MAX_PICTURES} pictures can be shown with one message.`)
          const dataUrl = await keptPicture(db, owner, input.conversationId, mention.ref.slice(KEPT_REF.length))
          if (!dataUrl) return missing(NOT_BROUGHT)
          if (dataUrl.length > MAX_IMAGE) return missing('the picture is too large to show.')
          return { item: { type: 'image', mention, path: 'not saved', shown: true }, image: { name: mention.label, dataUrl } }
        }
        // It travels inside this very message; only a picture needs a word.
        if (mention.kind === 'attachment' && looksLocal(mention.ref)) return sent.has(mention.label) ? { item: { type: 'image', mention, path: 'not saved', shown: true } } : null
        const wantsPicture = input.seesImages && !sent.has(mention.label) && /\.(?:png|jpe?g|gif|webp)$/i.test(`${mention.kind === 'attachment' ? mention.label : mention.ref}`) && pictures++ < MAX_PICTURES
        const file = await openMention(env, db, owner, input, mention, { content: true, image: wantsPicture })
        if (file.error || !file.type) {
          // A typed "@notes.md" may be anything; only a picked item must exist.
          const typed = (mention.kind === 'file' || mention.kind === 'folder') && input.text[mention.start + 1] !== '['
          return typed ? null : missing(file.error ?? 'it could not be opened.')
        }
        const path = file.path ?? file.name ?? mention.label
        if (file.type === 'text') return { item: { type: 'text', mention, path, content: file.content ?? '', truncated: file.truncated === true, facts: file.facts } }
        if (file.type === 'folder') return { item: { type: 'folder', mention, path, listing: file.listing ?? [], truncated: file.truncated === true } }
        if (file.type === 'image') {
          const image = file.dataUrl ? { name: mention.label, dataUrl: file.dataUrl } : undefined
          return { item: { type: 'image', mention, path, shown: sent.has(mention.label) || Boolean(image), facts: file.facts }, image }
        }
        return { item: { type: 'binary', mention, path, mediaType: file.mediaType ?? 'unknown type', bytes: file.bytes ?? 0, facts: file.facts } }
      } catch {
        return missing('it could not be opened.')
      }
    }),
  )
  const items: ResolvedMention[] = []
  for (const entry of resolved) {
    if (!entry) continue
    items.push(entry.item)
    if (entry.image) images.push(entry.image)
  }
  return { note: mentionNote(items, { maxChars: input.maxChars }), images }
}
