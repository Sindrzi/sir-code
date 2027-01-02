// Opening an attachment large, over the app. Anything can ask for it with an
// event; the one AttachmentPreview on the page shows it.

import type { MentionKind, MentionPreview } from '../../shared/mentions'
import type { ChatKind } from '../../shared/types'
import { api } from './api'

/** Where a mention is read from: a saved chat, or what a new one will use. */
export type MentionPlace = { conversationId?: string; workdir?: string | null; projectId?: string | null; /** A new chat in Chat mode has only its own files, kept under the id it will have. */ kind?: ChatKind; chat?: string }

export type PreviewItem = {
  label: string
  /** Shown as it is, when the app already has it. */
  ready?: MentionPreview
  /** Read through the Worker otherwise. */
  mention?: { kind: MentionKind; ref: string; place: MentionPlace }
}

export const PREVIEW_EVENT = 'sircode:attachment-preview'
export type PreviewRequest = { items: PreviewItem[]; index: number }

export const openAttachmentPreview = (items: PreviewItem[], index = 0) =>
  void window.dispatchEvent(new CustomEvent<PreviewRequest>(PREVIEW_EVENT, { detail: { items, index } }))

export const placeParams = ({ conversationId, workdir, projectId, kind, chat }: MentionPlace) => {
  const params = new URLSearchParams()
  if (conversationId) params.set('conversationId', conversationId)
  else if (kind === 'chat') {
    params.set('kind', kind)
    if (chat) params.set('chat', chat)
  } else {
    if (workdir) params.set('workdir', workdir)
    if (projectId) params.set('projectId', projectId)
  }
  return params
}

export function readMention(kind: MentionKind, ref: string, place: MentionPlace): Promise<MentionPreview> {
  const params = placeParams(place)
  params.set('kind', kind)
  params.set('ref', ref)
  return api<MentionPreview>(`/mentions/open?${params}`)
}

export const isPictureName = (name: string) => /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(name)
export const isVideoName = (name: string) => /\.(?:mp4|webm|ogv|mov|m4v)$/i.test(name)
