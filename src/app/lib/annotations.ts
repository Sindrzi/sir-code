import type { Attachment } from './desktop'

/** A screenshot attached from an annotation, with what it shows. */
export type AnnotationOffer = Attachment

const EVENT = 'sircode:annotate'
let listeners = 0
// A global shortcut can take a screenshot while no composer is mounted (for
// example on Settings). Keep it until one is, instead of losing it.
let waiting: Attachment[] = []

export function offerAnnotation(attachment: Attachment) {
  if (!listeners) {
    waiting.push(attachment)
    return
  }
  window.dispatchEvent(new CustomEvent<Attachment>(EVENT, { detail: attachment }))
}

export function onAnnotation(listener: (attachment: Attachment) => void): () => void {
  listeners += 1
  const handler = (event: Event) => listener((event as CustomEvent<Attachment>).detail)
  window.addEventListener(EVENT, handler)
  if (waiting.length) {
    const pending = waiting
    waiting = []
    queueMicrotask(() => {
      if (!listeners) {
        waiting.push(...pending)
        return
      }
      for (const attachment of pending) window.dispatchEvent(new CustomEvent<Attachment>(EVENT, { detail: attachment }))
    })
  }
  return () => {
    listeners = Math.max(0, listeners - 1)
    window.removeEventListener(EVENT, handler)
  }
}

export function screenshotAttachment({
  dataUrl,
  target,
  context,
  note,
  summary,
}: {
  dataUrl: string
  target: string
  context: string
  note: string
  summary?: string
}): Attachment {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  return {
    kind: 'image',
    name: target,
    note: note.trim() || undefined,
    summary: summary ?? target,
    size: Math.floor((base64.length * 3) / 4),
    mediaType: 'image/png',
    dataUrl,
    context: [note.trim() ? `Comment: ${note.trim()}` : '', context].filter(Boolean).join('\n'),
  }
}
