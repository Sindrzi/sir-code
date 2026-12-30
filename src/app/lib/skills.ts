// The skills of this computer and packages from GitHub, for Plugins and the
// slash menu.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { SkillInfo, SkillList, SkillPackage } from '../../shared/skills'
import { api } from './api'

/** Whose project skills: a chat's, or those of the project or folder a new chat starts in. */
export type SkillTarget = { conversationId?: string | null; projectId?: string | null; folder?: string | null }

const query = (target: SkillTarget, extra: Record<string, string | undefined> = {}) =>
  new URLSearchParams(Object.entries({ ...target, ...extra }).filter((entry): entry is [string, string] => Boolean(entry[1]))).toString()

export const useSkills = (target: SkillTarget, enabled = true) =>
  useQuery({
    queryKey: ['skills', target],
    queryFn: () => api<SkillList>(`/skills?${query(target)}`),
    enabled,
    // The folders change on disk, by the agent or an editor.
    staleTime: 10_000,
  })

export const useSkillText = (target: SkillTarget, id: string | null, section?: string) =>
  useQuery({
    queryKey: ['skill-text', target, id, section],
    queryFn: () => api<{ content: string }>(`/skills/text?${query(target, { id: id ?? '', section })}`),
    enabled: Boolean(id),
    staleTime: 0,
    gcTime: 0,
  })

function useChange<Input, Output>(send: (input: Input) => Promise<Output>) {
  const client = useQueryClient()
  return useMutation({ mutationFn: send, onSettled: () => client.invalidateQueries({ queryKey: ['skills'] }) })
}

export const useSkillSwitch = () => useChange((json: { id: string; on: boolean }) => api('/skills/state', { method: 'PUT', json }))
export const useLookAtPackage = () => useMutation({ mutationFn: (address: string) => api<SkillPackage>('/skills/look', { method: 'POST', json: { address } }) })
export const useInstallSkills = () => useChange((json: { address: string; commit: string; names: string[] }) => api('/skills/install', { method: 'POST', json }))
export const useRemoveSkills = () => useChange((names: string[]) => api('/skills/remove', { method: 'POST', json: { names } }))

/** The skills a message can start with, for the slash menu: "/wri" finds writing-plans, "/plans" too. */
export function skillsForMenu(skills: SkillInfo[], typed: string): SkillInfo[] {
  const word = typed.toLowerCase()
  const starts = (skill: SkillInfo) => skill.call.startsWith(word) || skill.name.startsWith(word)
  const on = skills.filter((skill) => skill.on)
  return word ? [...on.filter(starts), ...on.filter((skill) => !starts(skill) && word.length > 1 && skill.call.includes(word))] : on
}
