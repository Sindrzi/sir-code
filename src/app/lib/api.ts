import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { DEFAULT_EFFORT } from '../../shared/config'
import type { ChatGptList, Conversation, ConversationMark, Me, MemoryFact, MemoryNote, MemoryNoteFull, Message, Project, SearchHit } from '../../shared/types'
import type { TransportRequest } from '../../shared/transport'
import { forgetChats } from './keptForReload'
import type { ModelsPage } from './modelGroups'
import { send } from './transport'

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public resetsAt?: number,
    /** The chat a message sent earlier went to. */
    public conversationId?: string,
  ) {
    super(message)
  }
}

export async function readError(response: Response): Promise<ApiError> {
  let message = response.statusText || 'Request failed.'
  let code: string | undefined
  let resetsAt: number | undefined
  let conversationId: string | undefined
  try {
    const body = (await response.json()) as { error?: string; message?: string; resetsAt?: number; conversationId?: string }
    message = body.message ?? body.error ?? message
    code = body.error
    resetsAt = body.resetsAt
    conversationId = body.conversationId
  } catch {
    /* no body */
  }
  return new ApiError(response.status, message, code, resetsAt, conversationId)
}

export async function api<T>(path: string, init?: TransportRequest & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {}
  const response = await send(path, {
    ...rest,
    headers: { accept: 'application/json', ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  if (!response.ok) throw await readError(response)
  return (await response.json()) as T
}

export type ConversationPage = { conversation: Conversation; messages: Message[]; marks?: ConversationMark[] }

export const useMe = () =>
  useQuery({
    queryKey: ['me'],
    queryFn: () => api<Me>('/me'),
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    // Until an API key is configured, keep checking so the app unlocks on its
    // own once the owner adds one.
    refetchInterval: (query) => (query.state.data && !query.state.data.capabilities.ai ? 4_000 : false),
  })
/** Looks again while the server reads the ChatGPT list, and when it may ask for one that could not be read. */
export const lookAgain = (list: ChatGptList | undefined): number | false => (list === 'reading' ? 1_500 : list === 'unread' ? 90_000 : false)
export const useModels = () =>
  useQuery({
    queryKey: ['models'],
    queryFn: () => api<ModelsPage>('/models'),
    staleTime: 60_000,
    refetchInterval: (query) => lookAgain(query.state.data?.chatgpt),
  })
/** Asks the providers for their lists: `true` for all of them now, `false` for those older than a day. */
export const useRefreshModels = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (force: boolean) => api<{ changed: boolean; problem?: string }>('/models/refresh', { method: 'POST', json: { force } }),
    onSuccess: ({ changed }, force) => {
      if (changed || force) void client.invalidateQueries({ queryKey: ['models'] })
      if (force) void client.invalidateQueries({ queryKey: ['providers'] })
    },
  })
}
export const useConversations = () =>
  useQuery({
    queryKey: ['conversations'],
    queryFn: () => api<{ items: Conversation[] }>('/conversations'),
    // Replies also start and end without this window: finished work wakes a
    // chat. Watch closely while one runs, and look in now and then otherwise.
    refetchInterval: (query) => (query.state.data?.items.some((chat) => chat.working || chat.needsApproval) ? 3_000 : 10_000),
  })

/** The chats of one project, also those too old for the general list. */
export const useProjectConversations = (projectId: string | undefined) =>
  useQuery({
    queryKey: ['conversations', projectId],
    queryFn: () => api<{ items: Conversation[] }>(`/conversations?projectId=${encodeURIComponent(projectId!)}`),
    enabled: Boolean(projectId),
  })

/** Messages across every chat, for the sidebar search. */
export const useSearchHistory = (query: string) =>
  useQuery({
    queryKey: ['search', query],
    queryFn: () => api<{ items: SearchHit[] }>(`/search?q=${encodeURIComponent(query)}`),
    enabled: query.trim().length >= 2,
    staleTime: 15_000,
  })

export type Settings = { instructions: string; limit: number; compactTokens: number; subagentDepth: number; subagentLimit: number; pinnedTools?: string[]; smartToolSearch?: boolean; goalModel?: string; shareLocation?: boolean }

export type ToolCategoryInfo = { id: string; name: string; description: string; count: number; parent: string | null }

/** The agent's tool categories, for the pinning list in Settings. */
export const useToolCatalog = () =>
  useQuery({ queryKey: ['tool-catalog'], queryFn: () => api<{ items: ToolCategoryInfo[] }>('/tool-catalog'), staleTime: Infinity })

/** The person's own instructions for the assistant. */
export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings'), staleTime: 60_000, retry: false })

export function useSaveSettings() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { instructions?: string; compactTokens?: number; subagentDepth?: number; subagentLimit?: number; pinnedTools?: string[]; smartToolSearch?: boolean; goalModel?: string; shareLocation?: boolean }) => api<Settings>('/settings', { method: 'PUT', json: input }),
    onSuccess: (settings) => client.setQueryData(['settings'], settings),
  })
}
export const useConversation = (id: string | undefined) =>
  useQuery({
    queryKey: ['conversation', id],
    queryFn: () => api<ConversationPage>(`/conversations/${id}`),
    enabled: Boolean(id),
    staleTime: 60_000,
    // A missing chat is an answer, not a hiccup.
    retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status < 500),
  })

/** When the person last named a chat in this window. */
const renamedAt = new Map<string, number>()
/** Whether what was asked for at `asked` may not know the name the person gave. */
export const renamedSince = (id: string, asked: number): boolean => (renamedAt.get(id) ?? -1) >= asked

export async function renameChat(client: QueryClient, { id, title }: { id: string; title: string }): Promise<void> {
  const { conversation } = await api<{ conversation: Conversation }>(`/conversations/${id}`, { method: 'PATCH', json: { title } })
  renamedAt.set(id, performance.now())
  client.setQueriesData<{ items: Conversation[] }>({ queryKey: ['conversations'] }, (old) => old && { items: old.items.map((c) => (c.id === conversation.id ? conversation : c)) })
  client.setQueryData<ConversationPage>(['conversation', conversation.id], (old) => old && { ...old, conversation })
}

export function useRenameConversation() {
  const client = useQueryClient()
  return useMutation({ mutationFn: (input: { id: string; title: string }) => renameChat(client, input) })
}

export function useSetConversationModel() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, model, effort }: { id: string; model: string; effort?: string }) => api<{ conversation: Conversation }>(`/conversations/${id}`, { method: 'PATCH', json: { model, effort } }),
    onMutate: ({ id, model, effort }) => {
      client.setQueryData<ConversationPage>(['conversation', id], (old) => old && { ...old, conversation: { ...old.conversation, model, ...(effort === undefined ? {} : { effort: effort === DEFAULT_EFFORT ? '' : effort }) } })
    },
  })
}

/** What the assistant remembers: always-prompted facts, and notes read on demand. */
export const useMemory = () =>
  useQuery({ queryKey: ['memory'], queryFn: () => api<{ facts: MemoryFact[]; notes: MemoryNote[] }>('/memory'), staleTime: 30_000 })

export const useMemoryNote = (id: string | null) =>
  useQuery({
    queryKey: ['memory', 'note', id],
    queryFn: () => api<{ note: MemoryNoteFull }>(`/memory/notes/${id}`).then((body) => body.note),
    enabled: Boolean(id),
  })

const invalidateMemory = (client: ReturnType<typeof useQueryClient>) => {
  void client.invalidateQueries({ queryKey: ['memory'] })
}

export function useSaveMemoryFact() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, topic, value }: { id?: string; topic: string; value: string }) =>
      id ? api<{ fact: MemoryFact }>(`/memory/facts/${id}`, { method: 'PATCH', json: { topic, value } }) : api<{ fact: MemoryFact }>('/memory/facts', { method: 'POST', json: { topic, value } }),
    onSuccess: () => invalidateMemory(client),
  })
}

export function useDeleteMemoryFact() {
  const client = useQueryClient()
  return useMutation({ mutationFn: (id: string) => api(`/memory/facts/${id}`, { method: 'DELETE' }), onSuccess: () => invalidateMemory(client) })
}

export function useSaveMemoryNote() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...note }: { id?: string; title: string; description: string; content: string }) =>
      id ? api<{ note: MemoryNote }>(`/memory/notes/${id}`, { method: 'PATCH', json: note }) : api<{ note: MemoryNote }>('/memory/notes', { method: 'POST', json: note }),
    onSuccess: (_, variables) => {
      invalidateMemory(client)
      if (variables.id) void client.invalidateQueries({ queryKey: ['memory', 'note', variables.id] })
    },
  })
}

export function useDeleteMemoryNote() {
  const client = useQueryClient()
  return useMutation({ mutationFn: (id: string) => api(`/memory/notes/${id}`, { method: 'DELETE' }), onSuccess: () => invalidateMemory(client) })
}

/** How many secrets belong to the project itself; an error when the store does not say. */
export const useSecretCount = (projectId: string | undefined) =>
  useQuery({
    queryKey: ['secret-count', projectId],
    queryFn: () =>
      api<{ items?: { scope?: string; scopeId?: string }[] }>(`/secrets?projectId=${encodeURIComponent(projectId!)}`).then(
        ({ items }) => (items ?? []).filter((item) => item.scope === 'project' && item.scopeId === projectId).length,
      ),
    enabled: Boolean(projectId),
    retry: false,
    // Asked right before something is deleted: an old number would be a lie.
    staleTime: 0,
    gcTime: 0,
  })

export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api<{ items: Project[] }>('/projects'), staleTime: 30_000 })

/** Keeps every cached view of a project's chats in step after a change. */
function useProjectMutations() {
  const client = useQueryClient()
  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ['projects'] })
    void client.invalidateQueries({ queryKey: ['conversations'] })
    void client.invalidateQueries({ queryKey: ['conversation'] })
  }
  return { client, invalidate }
}

export function useCreateProject() {
  const { client, invalidate } = useProjectMutations()
  return useMutation({
    mutationFn: (input: { name: string; path: string; instructions: string }) => api<{ project: Project }>('/projects', { method: 'POST', json: input }),
    onSuccess: ({ project }) => {
      client.setQueryData<{ items: Project[] }>(['projects'], (old) => ({ items: [project, ...(old?.items ?? [])] }))
      invalidate()
    },
  })
}

export function useUpdateProject() {
  const { client, invalidate } = useProjectMutations()
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string; name?: string; path?: string; instructions?: string }) =>
      api<{ project: Project }>(`/projects/${id}`, { method: 'PATCH', json: patch }),
    onSuccess: ({ project }) => {
      client.setQueryData<{ items: Project[] }>(['projects'], (old) =>
        old && { items: old.items.map((item) => (item.id === project.id ? project : item)) },
      )
      invalidate()
    },
  })
}

export function useDeleteProject() {
  const { invalidate } = useProjectMutations()
  return useMutation({
    mutationFn: (id: string) => api<{ secrets: number }>(`/projects/${id}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  })
}

/** Pin a chat, move it into a project, or both. */
export function useUpdateConversation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string; pinned?: boolean; archived?: boolean; projectId?: string | null }) =>
      api<{ conversation: Conversation }>(`/conversations/${id}`, { method: 'PATCH', json: patch }),
    onSuccess: ({ conversation }, { projectId }) => {
      client.setQueriesData<{ items: Conversation[] }>({ queryKey: ['conversations'] }, (old) => old && { items: old.items.map((c) => (c.id === conversation.id ? conversation : c)) })
      client.setQueryData<ConversationPage>(['conversation', conversation.id], (old) => old && { ...old, conversation })
      // The project's own list may never have held this chat.
      if (projectId) void client.invalidateQueries({ queryKey: ['conversations', projectId] })
    },
  })
}

export function useDuplicateConversation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ conversation: Conversation }>(`/conversations/${id}/duplicate`, { method: 'POST' }),
    onSuccess: ({ conversation }) => {
      client.setQueryData<{ items: Conversation[] }>(['conversations'], (old) =>
        old ? { items: [conversation, ...old.items.filter((chat) => chat.id !== conversation.id)] } : old,
      )
    },
  })
}

export function useDeleteConversation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api(`/conversations/${id}`, { method: 'DELETE' }),
    onSuccess: (_, id) => {
      client.setQueriesData<{ items: Conversation[] }>({ queryKey: ['conversations'] }, (old) => old && { items: old.items.filter((c) => c.id !== id) })
      client.removeQueries({ queryKey: ['conversation', id] })
      forgetChats(id)
    },
  })
}

export function useDeleteAllConversations() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api('/account/conversations', { method: 'DELETE' }),
    onSuccess: () => {
      client.setQueriesData({ queryKey: ['conversations'] }, { items: [] })
      client.removeQueries({ queryKey: ['conversation'] })
      forgetChats(null)
    },
  })
}
