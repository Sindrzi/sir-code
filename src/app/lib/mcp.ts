// The MCP servers of this computer and of a project, for Plugins.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { McpList, McpSettings, McpState } from '../../shared/mcp'
import { api } from './api'

const at = (projectId: string) => (projectId ? `?projectId=${encodeURIComponent(projectId)}` : '')

export const useMcp = (projectId: string) =>
  useQuery({
    queryKey: ['mcp', projectId],
    queryFn: () => api<McpList>(`/mcp${at(projectId)}`),
    // A server that starts is followed closely; the others may crash or come back.
    refetchInterval: (query) => (query.state.data?.servers.some((server) => server.state === 'starting') ? 1_000 : 10_000),
  })

function useChange<Input, Output = unknown>(send: (input: Input) => Promise<Output>) {
  const client = useQueryClient()
  return useMutation({ mutationFn: send, onSettled: () => client.invalidateQueries({ queryKey: ['mcp'] }) })
}

const post = <T>(action: string, projectId: string, json: unknown) => api<T>(`/mcp/${action}${at(projectId)}`, { method: 'POST', json })

export const useSaveMcp = () => useChange((json: { name: string; previous?: string; settings: McpSettings }) => post<{ id: string }>('save', '', json))
export const usePasteMcp = () => useChange((text: string) => post<{ ids: string[] }>('paste', '', { text }))
export const useRemoveMcp = (projectId: string) => useChange((id: string) => post('remove', projectId, { id }))
export const useSwitchMcp = (projectId: string) => useChange((json: { id: string; on: boolean }) => post('enable', projectId, json))
export const useTrustMcp = (projectId: string) => useChange((json: { id: string; on: boolean }) => post('trust', projectId, json))
export const useAllowMcp = (projectId: string) => useChange((json: { id: string; digest: string }) => post('allow', projectId, json))
export function useTestMcp(projectId: string) {
  const client = useQueryClient()
  const refresh = () => client.invalidateQueries({ queryKey: ['mcp'] })
  return useMutation({
    mutationFn: (id: string) => post<{ state: McpState; error?: string; tools?: number }>('test', projectId, { id }),
    // The answer may take ten seconds; "Starting…" should show meanwhile.
    onMutate: () => void setTimeout(refresh, 400),
    onSettled: refresh,
  })
}

/** Splits a typed command line, quotes kept together. A backslash is a letter: Windows paths are full of them. */
export function splitArgs(line: string): string[] {
  const found: string[] = []
  let word: string | null = null
  let quote = ''
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = ''
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      word ??= ''
    } else if (/\s/.test(char)) {
      if (word !== null) found.push(word)
      word = null
    } else word = (word ?? '') + char
  }
  if (word !== null) found.push(word)
  return found
}

/** The line splitArgs reads back as the same words. */
export const joinArgs = (words: string[]): string => words.map((word) => (word && !/[\s"']/.test(word) ? word : word.includes('"') ? `'${word.replaceAll("'", `'"'"'`)}'` : `"${word}"`)).join(' ')

/** "NAME=value" or "Name: value" lines as pairs; the first line that is neither, as the problem. */
export function readPairs(text: string, separator: '=' | ':'): { pairs: Record<string, string>; problem?: string } {
  const pairs: Record<string, string> = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const cut = line.indexOf(separator)
    if (cut < 1) return { pairs, problem: line.trim().slice(0, 40) }
    pairs[line.slice(0, cut).trim()] = line.slice(cut + 1).trim()
  }
  return { pairs }
}

export const writePairs = (pairs: Record<string, string> = {}, separator: '=' | ':') =>
  Object.entries(pairs)
    .map(([name, value]) => `${name}${separator}${separator === ':' ? ' ' : ''}${value}`)
    .join('\n')
