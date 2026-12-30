import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'

import type { Conversation } from '../../shared/types'
import { backStep, offerFiles, replyNotices } from '../lib/phone'
import { platform } from '../lib/platform'
import { useJoinableReplies } from '../lib/turn'

const onChat = (path: string) => /^\/(?:c\/[^/]+)?\/?$/.test(path)

/** The popup on top, if one is open. The Models page is itself a list, so lists count only in a chat. */
const popup = () => [...document.querySelectorAll<HTMLElement>(`[role="dialog"], [data-sheet], [role="menu"]${onChat(location.pathname) ? ', [role="listbox"]' : ''}`)].at(-1)

/** Every popup already closes on Escape, so the back button presses it. */
function pressEscape(on: HTMLElement) {
  const target = on.contains(document.activeElement) ? document.activeElement! : on
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

/** The back button, notifications and shared photos of the phone app. Shows nothing. */
export function PhoneParts({ drawer, onCloseDrawer }: { drawer: boolean; onCloseDrawer: () => void }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const client = useQueryClient()

  useEffect(
    () =>
      platform().onBack(() => {
        const open = popup()
        const step = backStep({ covered: Boolean(open) || drawer, path: location.pathname, depth: Number(history.state?.idx) || 0 })
        if (step === 'leave') return false
        if (step === 'back') navigate(-1)
        else if (step === 'home') navigate('/', { replace: true })
        else if (open) pressEscape(open)
        else onCloseDrawer()
        return true
      }),
    [navigate, drawer, onCloseDrawer],
  )

  useEffect(() => platform().onOpenChat((conversationId) => navigate(`/c/${conversationId}`)), [navigate])

  useEffect(
    () =>
      platform().onShare((files) => {
        if (!onChat(pathname)) navigate('/')
        offerFiles(files)
      }),
    [navigate, pathname],
  )

  const active = useRef(true)
  useEffect(() => platform().onActive((now) => void (active.current = now)), [])
  const replies = useJoinableReplies()
  const before = useRef(replies)
  useEffect(() => {
    const last = before.current
    before.current = replies
    if (active.current) return
    const chats = client.getQueryData<{ items: Conversation[] }>(['conversations'])?.items
    for (const notice of replyNotices(last, replies, (id) => chats?.find((chat) => chat.id === id)?.title)) void platform().notify(notice)
  }, [replies, client])

  return null
}
