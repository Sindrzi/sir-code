// The person's permission rules, for the approval card and Settings → Security.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { PermissionRule, RuleEffect, RuleScope } from '../../shared/rules'
import { api } from './api'

export type RuleInput = { effect: RuleEffect; tool: string; matches: string[]; scope: RuleScope; conversationId?: string; projectId?: string }

export const useRules = () => useQuery({ queryKey: ['rules'], queryFn: () => api<{ items: PermissionRule[] }>('/rules'), staleTime: 0 })

function useChange<Input>(send: (input: Input) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({ mutationFn: send, onSettled: () => client.invalidateQueries({ queryKey: ['rules'] }) })
}
export const useSaveRule = () =>
  useChange(({ id, ...json }: RuleInput & { id?: string }) => api(id ? `/rules/${encodeURIComponent(id)}` : '/rules', { method: id ? 'PUT' : 'POST', json }))
export const useRemoveRule = () => useChange((id: string) => api(`/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }))
