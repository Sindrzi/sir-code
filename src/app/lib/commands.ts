// Slash commands kept in files, for the "/" menu and Plugins → Commands.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { CommandList, CustomCommand } from '../../shared/customCommands'
import { api } from './api'
import type { SkillTarget } from './skills'

const query = (target: SkillTarget) => new URLSearchParams(Object.entries(target).filter((entry): entry is [string, string] => Boolean(entry[1]))).toString()

export const useCommands = (target: SkillTarget, enabled = true) =>
  useQuery({ queryKey: ['commands', target], queryFn: () => api<CommandList>(`/commands?${query(target)}`), enabled, staleTime: 5_000 })

function useChange<Input>(target: SkillTarget, action: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (json: Input) => api(`/commands/${action}?${query(target)}`, { method: 'POST', json }),
    onSettled: () => client.invalidateQueries({ queryKey: ['commands'] }),
  })
}
export type CommandInput = { scope: CustomCommand['scope']; name: string; content: string; path?: string; previous?: string }
export const useSaveCommand = (target: SkillTarget) => useChange<CommandInput>(target, 'save')
export const useRemoveCommand = (target: SkillTarget) => useChange<{ path: string; previous: string }>(target, 'remove')
