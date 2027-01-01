// The goal of the open chat, as the server has it.

import { useQuery, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import type { Goal } from '../../shared/goal'
import { api } from './api'
import { useSpokenIn } from './dictations'
import { newChat } from './newChats'
import { isPhone } from './platform'
import { between } from './transport'

const JUDGE_BEGINS = 600
type GoalPage = { goal: Goal | null }
const key = (conversationId: string) => ['goal', conversationId] as const
const path = (conversationId: string) => `/conversations/${conversationId}/goal`

export const isLive = (goal: Goal | null | undefined): goal is Goal & { status: 'active' | 'paused' } => goal?.status === 'active' || goal?.status === 'paused'

/** `reply` is the reply on screen: with each one the goal may have moved on, or be new. */
export function useGoal(client: QueryClient, conversationId: string | undefined, reply: string | null): Goal | null {
  const { data } = useQuery({
    queryKey: key(conversationId ?? ''),
    queryFn: () => api<GoalPage>(path(conversationId!)),
    enabled: Boolean(conversationId),
    refetchInterval: ({ state }) => (state.data?.goal?.status !== 'active' ? false : document.hidden && isPhone() ? 15_000 : between(3_000)),
  })
  useEffect(() => {
    if (!conversationId) return
    const look = () => void client.invalidateQueries({ queryKey: key(conversationId) })
    look()
    // The judge begins a moment after a reply has ended.
    const timer = reply ? undefined : setTimeout(look, JUDGE_BEGINS)
    return () => clearTimeout(timer)
  }, [client, conversationId, reply])
  const goal = data?.goal ?? null
  // The judge writes its card between replies, when nothing else looks at the messages.
  const stand = goal && `${goal.status} ${goal.turns} ${goal.reason}`
  useEffect(() => {
    if (conversationId && stand) void client.invalidateQueries({ queryKey: ['conversation', conversationId] })
  }, [client, conversationId, stand])
  return goal
}

const keep = (client: QueryClient, conversationId: string, page: GoalPage) => {
  client.setQueryData<GoalPage>(key(conversationId), page)
  return page.goal
}
export const loadGoal = async (client: QueryClient, conversationId: string) => keep(client, conversationId, await api<GoalPage>(path(conversationId)))
export const endGoal = async (client: QueryClient, conversationId: string) => keep(client, conversationId, await api<GoalPage>(path(conversationId), { method: 'DELETE' }))
/** Stop between two replies: the next one does not start. Returns what to tell the person; a goal that was met just then has its own card. */
export const stopGoal = async (client: QueryClient, conversationId: string): Promise<string | null> => {
  await api('/chat/stop', { method: 'POST', json: { conversationId } })
  return (await loadGoal(client, conversationId))?.status === 'paused' ? 'The goal is paused.' : null
}
/** Gives a chat whose reply is running a goal; the reply hears about it. */
export const setGoal = async (client: QueryClient, conversationId: string, condition: string) => keep(client, conversationId, await api<GoalPage>(path(conversationId), { method: 'PUT', json: { condition } }))

const REPEAT = 4_000
const sayWaits = (chats: string) => {
  for (const chat of chats.split(' ')) {
    const known = newChat(chat)
    // A chat that was never sent has no goal.
    const conversationId = known ? known.conversationId : chat
    if (conversationId) void api(`${path(conversationId)}/speaking`, { method: 'POST' }).catch(() => {})
  }
}
/** While the person talks in these chats, their goals start no reply they would have to talk into. */
export function useGoalWaits(spoken: string): void {
  useEffect(() => {
    if (!spoken) return
    sayWaits(spoken)
    const timer = setInterval(() => sayWaits(spoken), REPEAT)
    return () => clearInterval(timer)
  }, [spoken])
}
/** The same for every dictation of this window. */
export function useGoalsWait(): void {
  const { spoken, opening } = useSpokenIn()
  // Said once: a dictation that waits for a download can stand there for hours.
  useEffect(() => {
    if (opening) sayWaits(opening)
  }, [opening])
  useGoalWaits(spoken)
}
