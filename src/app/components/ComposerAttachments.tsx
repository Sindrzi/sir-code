import { LoaderCircle, Play, X } from 'lucide-react'

import { shortFacts } from '../../shared/fileFacts'
import type { Mention } from '../../shared/mentions'
import { openAttachmentPreview, type MentionPlace, type PreviewItem } from '../lib/attachmentPreview'
import { formatSize } from '../lib/desktop'
import type { ComposerFile } from '../lib/useComposerMentions'
import { MentionIcon, useOpenMention } from './MentionChip'
import { ShownImage, ShownVideo } from './Shown'

const chip = 'flex max-w-full items-center rounded-control border border-line bg-surface-2 text-[12px] text-muted'
const removeButton = 'mr-1 grid size-5 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-line hover:text-fg'

/** What the message carries, above its text: files with a preview, then the other mentions. */
export function ComposerAttachments({
  files,
  previews,
  others,
  place,
  onRemove,
}: {
  files: ComposerFile[]
  previews: PreviewItem[]
  others: Mention[]
  place: MentionPlace
  onRemove: (mention: Pick<Mention, 'kind' | 'ref'>) => void
}) {
  const open = useOpenMention()
  if (!files.length && !others.length) return null
  return (
    <ul className="scrollbar-thin flex max-h-36 flex-wrap gap-1.5 overflow-y-auto px-3 pt-3" aria-label="Attachments">
      {files.map((file, index) => (
        <li key={file.label} className={chip}>
          <button
            type="button"
            onClick={() => openAttachmentPreview(previews, index)}
            title={file.context ?? `Open ${file.label}`}
            aria-label={`Preview ${file.label}`}
            className="flex min-w-0 items-center gap-1.5 rounded-control py-1 pl-1 pr-1.5 text-left"
          >
            <FileThumb file={file} />
            <span className="max-w-[180px] truncate font-medium text-fg">{file.note || file.label}</span>
            <span className="shrink-0 text-faint">{[...shortFacts(file.facts), formatSize(file.size)].join(' · ')}</span>
            {file.saving && <LoaderCircle className="size-3 shrink-0 animate-spin text-faint" aria-label="Adding" />}
          </button>
          <button type="button" aria-label={`Remove ${file.label}`} onClick={() => onRemove({ kind: 'attachment', ref: file.ref })} className={removeButton}>
            <X className="size-3" />
          </button>
        </li>
      ))}
      {others.map((mention) => {
        const inner = (
          <>
            <MentionIcon kind={mention.kind} name={mention.label} className="size-3.5 shrink-0 text-faint" />
            <span className="max-w-[200px] truncate font-medium text-fg">{mention.label}</span>
          </>
        )
        const look = 'flex h-7 min-w-0 items-center gap-1.5 pl-2 pr-1.5'
        return (
          <li key={`${mention.kind}:${mention.ref}`} className={chip}>
            {/* Opening a chat would leave the message being written. */}
            {mention.kind === 'chat' ? (
              <span className={look} title={`Chat: ${mention.label}`}>
                {inner}
              </span>
            ) : (
              <button type="button" className={look} title={mention.kind === 'attachment' || mention.kind === 'artifact' ? `Open ${mention.label}` : mention.ref} onClick={() => void open(mention, place)}>
                {inner}
              </button>
            )}
            <button type="button" aria-label={`Remove ${mention.label}`} onClick={() => onRemove(mention)} className={removeButton}>
              <X className="size-3" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function FileThumb({ file }: { file: ComposerFile }) {
  const look = 'size-8 shrink-0 rounded-[6px] border border-line object-cover'
  if (file.url && file.mediaType?.startsWith('image/')) return <ShownImage src={file.dataUrl ?? file.url} alt="" className={look} />
  if (file.url && file.mediaType?.startsWith('video/')) {
    return (
      <span className="relative shrink-0">
        <ShownVideo src={file.url} muted preload="metadata" className={`${look} bg-black`} />
        <Play className="absolute inset-0 m-auto size-3 fill-white text-white drop-shadow" />
      </span>
    )
  }
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-[6px] border border-line bg-surface">
      <MentionIcon kind="attachment" name={file.label} className="size-3.5 text-faint" />
    </span>
  )
}
