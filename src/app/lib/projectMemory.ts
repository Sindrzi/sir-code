// The SIR.md and AGENTS.md files a chat follows, for /memory and Settings.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { joinPath, type ProjectMemoryInfo } from '../../shared/projectMemory'
import { api } from './api'

/** Whose files: a chat's, or those a chat not started yet would have. None: only the person's own. */
export type MemoryTarget = { conversationId?: string | null; projectId?: string | null; folder?: string | null }

const query = (target: MemoryTarget, extra: Record<string, string> = {}) =>
  new URLSearchParams(Object.entries({ ...target, ...extra }).filter((entry): entry is [string, string] => Boolean(entry[1]))).toString()

export const useProjectMemory = (target: MemoryTarget | null) =>
  useQuery({
    queryKey: ['project-memory', target],
    queryFn: () => api<ProjectMemoryInfo>(`/project-memory?${query(target ?? {})}`),
    enabled: Boolean(target),
    // The files change on disk, by the agent or an editor.
    staleTime: 0,
  })

export const useProjectMemoryFile = (target: MemoryTarget, path: string | null) =>
  useQuery({
    queryKey: ['project-memory-file', target, path],
    queryFn: () => api<{ path: string; content: string }>(`/project-memory/file?${query(target, { path: path ?? '' })}`),
    enabled: Boolean(path),
    staleTime: 0,
    gcTime: 0,
  })

export function useSaveProjectMemoryFile(target: MemoryTarget) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ path, ...json }: { path: string; content: string; previous: string | null }) =>
      api<{ path: string }>(`/project-memory/file?${query(target, { path })}`, { method: 'PUT', json }),
    onSuccess: () => {
      // The context meter counts these files.
      void client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === 'conversation' && queryKey[2] === 'context' })
      return client.invalidateQueries({ queryKey: ['project-memory'] })
    },
  })
}

const EVENT = 'sircode:project-memory'

type Opening = { target: MemoryTarget; path?: string }

/** /memory: shows the chat's files, or the editor with one of them, wherever the person is in the app. */
export const openProjectMemory = (target: MemoryTarget, path?: string) => window.dispatchEvent(new CustomEvent<Opening>(EVENT, { detail: { target, path } }))

export function onOpenProjectMemory(listener: (opening: Opening) => void): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<Opening>).detail)
  window.addEventListener(EVENT, handle)
  return () => window.removeEventListener(EVENT, handle)
}

export type NewMemoryFile = { path: string; title: string; description: string }

/** The files worth offering to create: those not there yet. */
export function missingFiles(info: ProjectMemoryInfo): NewMemoryFile[] {
  if (info.offline || !info.home) return []
  const there = new Set(info.files.map((file) => file.path.toLowerCase()))
  const root = [...(info.notOpen ?? []), ...(info.missing ?? [])].includes(info.root ?? '') ? null : info.root
  return [
    { path: joinPath(info.home, '.sircode/SIR.md'), title: 'Your own SIR.md', description: 'Followed in every chat on this computer.' },
    ...(root
      ? [
          { path: joinPath(root, 'SIR.md'), title: 'Project SIR.md', description: 'For everyone who works on this project. /init can write it for you.' },
          { path: joinPath(root, 'SIR.local.md'), title: 'SIR.local.md', description: 'Only yours, for this project. Add it to .gitignore.' },
        ]
      : []),
  ].filter((file) => !there.has(file.path.toLowerCase()))
}
