import { useQuery } from '@tanstack/react-query'

import type { InputImage } from '../../shared/types'
import { api } from './api'
import { underOneId, untilAnswered } from './clientIds'
import { isPhone } from './platform'
import type { QueuedMessage } from './queuedMessages'
import { between } from './transport'

/** `paused`: a reply was stopped, on any device, and the queue waits until somebody goes on. */
export type PromptQueuePage = { items: QueuedMessage[]; paused: boolean }

export const promptQueueKey = (conversationId: string) => ['promptQueue', conversationId] as const

/**
 * The chat's queue, shared with the agent. While a reply is running the agent's
 * queue tools may change it, so poll; otherwise a load is enough.
 */
export const usePromptQueue = (conversationId: string | undefined, live: boolean) =>
  useQuery({
    queryKey: promptQueueKey(conversationId ?? ''),
    queryFn: () => api<PromptQueuePage>(`/queue?conversationId=${encodeURIComponent(conversationId!)}`),
    enabled: Boolean(conversationId),
    staleTime: 1_000,
    refetchInterval: () => (!live ? false : document.hidden && isPhone() ? 15_000 : between(1_500)),
    // The agent may queue work while the window is in the background; keep the
    // shared list current so it sends as soon as the reply ends.
    refetchIntervalInBackground: true,
  })

const body = (conversationId: string, extra?: Record<string, unknown>) => ({ conversationId, ...extra })

export const promptQueueApi = {
  /** Safe to repeat: the row gets its id here, and one already added or sent is not added again. */
  add: (conversationId: string, content: string, images?: InputImage[], position?: number, approvals?: 'ask', rowId?: string) => {
    const ask = (id: string) =>
      api<PromptQueuePage>('/queue', { method: 'POST', json: body(conversationId, { id, content, ...(images?.length ? { images } : {}), ...(position ? { position } : {}), ...(approvals ? { approvals } : {}) }) })
    return rowId ? untilAnswered(() => ask(rowId)) : underOneId(conversationId, content, ask)
  },
  edit: (conversationId: string, itemId: string, content: string) =>
    api<PromptQueuePage>(`/queue/${encodeURIComponent(itemId)}`, { method: 'PATCH', json: body(conversationId, { content }) }),
  remove: (conversationId: string, itemId: string) =>
    api<PromptQueuePage>(`/queue/${encodeURIComponent(itemId)}?conversationId=${encodeURIComponent(conversationId)}`, { method: 'DELETE' }),
  reorder: (conversationId: string, ids: string[]) => api<PromptQueuePage>('/queue/reorder', { method: 'POST', json: body(conversationId, { ids }) }),
  resume: (conversationId: string) => api<PromptQueuePage>('/queue/resume', { method: 'POST', json: body(conversationId) }),
  clear: (conversationId: string) => api<PromptQueuePage>(`/queue?conversationId=${encodeURIComponent(conversationId)}`, { method: 'DELETE' }),
}
