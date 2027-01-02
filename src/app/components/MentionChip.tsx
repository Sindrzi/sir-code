import { useQuery } from '@tanstack/react-query'
import { Boxes, FileText, Folder, ImageIcon, MessageSquare, Paperclip, Play, Video } from 'lucide-react'
import { useNavigate, useParams } from 'react-router'

import { parseMentions, type Mention, type MentionKind } from '../../shared/mentions'
import { isPictureName, isVideoName, openAttachmentPreview, readMention, type MentionPlace, type PreviewItem } from '../lib/attachmentPreview'
import { cx } from '../lib/cx'
import { desktop } from '../lib/desktop'
import { keptMentionId, useKeptPicture } from '../lib/keptPictures'
import { ShownImage, ShownVideo } from './Shown'
import { useToast } from './ui'

/** An address only the message renderer makes; it never leaves the page. */
const SCHEME = 'sircode-mention:'

export function MentionIcon({ kind, name, className }: { kind: MentionKind; name: string; className?: string }) {
  const Icon =
    kind === 'chat'
      ? MessageSquare
      : kind === 'folder'
        ? Folder
        : kind === 'artifact'
          ? Boxes
          : isPictureName(name)
            ? ImageIcon
            : isVideoName(name)
              ? Video
              : kind === 'attachment'
                ? Paperclip
                : FileText
  return <Icon className={className} aria-hidden />
}

const travelsInside = (ref: string) => ref.startsWith('local-')

/** The mentions of a sent message as Markdown links the renderer turns into chips. */
export function mentionsToLinks(text: string): string {
  let result = ''
  let at = 0
  for (const { kind, ref, label, start, end } of parseMentions(text)) {
    // Entities, because the math step would read a backslash bracket as math.
    const safe = label.replace(/[^\p{L}\p{N} ]/gu, (char) => `&#${char.codePointAt(0)};`)
    const address = encodeURIComponent(ref).replace(/[()'*!]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)
    result += `${text.slice(at, start)}[${safe}](${SCHEME}${kind}/${address})`
    at = end
  }
  return result + text.slice(at)
}

export const isMentionLink = (href?: string): href is string => Boolean(href?.startsWith(SCHEME))

export function mentionFromLink(href: string): { kind: MentionKind; ref: string } | null {
  const [, kind, ref] = /^(chat|file|folder|attachment|artifact)\/(.+)$/.exec(href.slice(SCHEME.length)) ?? []
  if (!kind) return null
  try {
    return { kind: kind as MentionKind, ref: decodeURIComponent(ref) }
  } catch {
    return null
  }
}

/** Shows a mention where the app shows such things: a chat, the sidebar, or the large preview. */
export function useOpenMention() {
  const navigate = useNavigate()
  const toast = useToast()
  return async (mention: { kind: MentionKind; ref: string; label: string }, place: MentionPlace, siblings: PreviewItem[] = []) => {
    const { kind, ref, label } = mention
    if (kind === 'chat') {
      navigate(`/c/${ref}`)
      return
    }
    const item: PreviewItem = { label, mention: { kind, ref, place } }
    if (kind === 'attachment') {
      const at = siblings.findIndex((entry) => entry.mention?.ref === ref)
      openAttachmentPreview(at < 0 ? [item] : siblings, Math.max(at, 0))
      return
    }
    try {
      if (kind === 'artifact' && !ref.startsWith('chat/') && (await desktop()?.artifacts?.open(ref))) return
      const files = desktop()?.files
      const found = await readMention(kind, ref, place)
      // Without the desktop window there is no sidebar viewer to open it in.
      if (!found.path || !(await files?.open(found.path, null))?.ok) openAttachmentPreview([{ label, ready: found }])
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not open this.', 'danger')
    }
  }
}

/** A mention inside a sent message. */
export function MentionChip({ kind, target, label }: { kind: MentionKind; target: string; label: string }) {
  const { id } = useParams()
  const open = useOpenMention()
  const inner = (
    <>
      <MentionIcon kind={kind} name={label} className="size-3.5 shrink-0 opacity-70" />
      <span className="truncate">{label}</span>
    </>
  )
  const look = 'inline-flex max-w-full items-center gap-1 rounded-[7px] bg-accent-soft px-1.5 py-px align-bottom text-[0.92em] font-medium text-accent'
  if (kind === 'attachment' && travelsInside(target)) return <span className={look}>{inner}</span>
  const title = kind === 'chat' ? `Open the chat “${label}”` : kind === 'file' || kind === 'folder' ? target : `Open ${label}`
  return (
    <button type="button" title={title} onClick={() => void open({ kind, ref: target, label }, { conversationId: id })} className={cx(look, 'cursor-pointer transition-colors hover:bg-accent/20')}>
      {inner}
    </button>
  )
}

/** Pictures and videos a sent message mentions, as thumbnails under its bubble. */
export function MentionedMedia({ content }: { content: string }) {
  const { id } = useParams()
  const open = useOpenMention()
  const seen = new Set<string>()
  const mentions = parseMentions(content)
  const kept = mentions.filter((mention) => mention.kind === 'attachment' && keptMentionId(mention.ref) && !seen.has(mention.ref) && Boolean(seen.add(mention.ref)))
  const items = mentions.filter(
    (mention) =>
      mention.kind === 'attachment' && !travelsInside(mention.ref) && (isPictureName(mention.label) || isVideoName(mention.label)) && !seen.has(mention.ref) && Boolean(seen.add(mention.ref)),
  )
  if (!items.length && !kept.length) return null
  const siblings: PreviewItem[] = items.map(({ kind, ref, label }) => ({ label, mention: { kind, ref, place: { conversationId: id } } }))
  return (
    <div className="mt-1.5 flex max-w-[78%] flex-wrap justify-end gap-1.5">
      {kept.map((mention) => (
        <KeptThumbnail key={mention.ref} label={mention.label} pictureId={keptMentionId(mention.ref)!} />
      ))}
      {items.map((mention) => (
        <Thumbnail key={mention.ref} mention={mention} onOpen={() => void open(mention, { conversationId: id }, siblings)} />
      ))}
    </div>
  )
}

/** A picture that came with an imported chat. */
function KeptThumbnail({ label, pictureId }: { label: string; pictureId: string }) {
  const { id } = useParams()
  const { data: url } = useKeptPicture(id, pictureId)
  if (!url) return null
  return (
    <button
      type="button"
      onClick={() => openAttachmentPreview([{ label, ready: { type: 'image', name: label, mediaType: url.slice(5, url.indexOf(';')), url, downloadUrl: url } }])}
      title={label}
      aria-label={`Enlarge ${label}`}
      className="h-24 max-w-[180px] overflow-hidden rounded-tile border border-line bg-surface-2 transition-[border-color,opacity] hover:border-line-strong hover:opacity-90"
    >
      <img src={url} alt={label} className="h-full w-auto min-w-12 object-cover" />
    </button>
  )
}

function Thumbnail({ mention, onOpen }: { mention: Mention; onOpen: () => void }) {
  const { data } = useQuery({
    queryKey: ['mention-media', mention.ref],
    queryFn: () => readMention(mention.kind, mention.ref, {}),
    staleTime: Infinity,
    retry: false,
  })
  if (!data?.url) return null
  const video = data.mediaType?.startsWith('video/')
  return (
    <button
      type="button"
      onClick={onOpen}
      title={mention.label}
      aria-label={`Enlarge ${mention.label}`}
      className="relative h-24 max-w-[180px] overflow-hidden rounded-tile border border-line bg-surface-2 transition-[border-color,opacity] hover:border-line-strong hover:opacity-90"
    >
      {video ? (
        <>
          <ShownVideo src={data.url} preload="metadata" muted className="h-full w-auto object-cover" />
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid size-8 place-items-center rounded-full bg-black/60 text-white">
              <Play className="size-4 translate-x-px fill-current" />
            </span>
          </span>
        </>
      ) : (
        <ShownImage src={data.url} alt={mention.label} loading="lazy" className="h-full w-auto min-w-12 object-cover" />
      )}
    </button>
  )
}
