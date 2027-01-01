import { useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { KEYS_IN_CLOUD, KEYS_IN_PHONE, STORE_NAME, leftText, type KeysPlace } from '../../shared/keyStore'
import { api } from '../lib/api'
import { desktop } from '../lib/desktop'
import { Button, ConfirmDialog, useToast } from './ui'

type Answer = { place: KeysPlace | null }

const keys = (count: number) => (count === 1 ? '1 key or sign-in' : `${count} keys and sign-ins`)

/** Where the keys are and what that protects from, in plain words. */
export function keysPlaceText({ gone = 0, leaving = 0, ...place }: KeysPlace, inApp: boolean): { text: string; problem?: string } {
  const { text, problem } = whereKeysAre(place, Boolean(gone || leaving), inApp)
  const problems = [
    problem,
    gone && `${keys(gone)} ${gone === 1 ? 'is' : 'are'} no longer in ${STORE_NAME[place.kind]}. Remove ${gone === 1 ? 'that connection' : 'those connections'} below and add ${gone === 1 ? 'it' : 'them'} again, or sign in again.`,
    leaving && leftText(leaving, place.kind),
  ].filter(Boolean)
  return { text, ...(problems.length ? { problem: problems.join(' ') } : {}) }
}

function whereKeysAre({ kind, reason, left, kept }: KeysPlace, open: boolean, inApp: boolean): { text: string; problem?: string } {
  const store = STORE_NAME[kind]
  if (kind === 'cloud') return { text: KEYS_IN_CLOUD }
  if (kind === 'phone') return { text: KEYS_IN_PHONE }
  const others =
    kind === 'macos'
      ? 'macOS asks you before another program reads one.'
      : `A program that runs under your account can still ask ${kind === 'windows' ? 'Windows' : 'the system'} for them.`
  const safe = `That keeps them from other people, copied files and backups. ${others}`
  if (kind !== 'none' && !left && !reason && open) return { text: `${kept ? 'Your keys are' : 'New keys go'} ${kept ? 'in' : 'into'} ${store}, under “Sir Code”.` }
  if (kind !== 'none' && !left && !reason) return { text: kept ? `Your keys are in ${store}, under “Sir Code”. ${safe}` : `New keys go into ${store}, under “Sir Code”. ${safe}` }
  const plain = `${kept ? `${keys(left)} ${left === 1 ? 'stays' : 'stay'}` : 'Keys stay'} in Sir Code's own database on this computer, as plain text.`
  if (!inApp && kind === 'none') {
    return { text: `${left || !kept ? `The browser version keeps keys in Sir Code's own database on this computer, as plain text. ` : ''}The Sir Code app keeps them in the system's key manager.${kept ? ' Those that are there work only in the app.' : ''}` }
  }
  return left || !kept ? { text: plain, problem: reason ?? `They are moved into ${store} at the next start.` } : { text: `Your keys are in ${store}, under “Sir Code”.`, problem: reason }
}

/** The line in Settings that says where keys and sign-ins are, with the way to end them all. */
export function KeysPlaceLine({ onChange }: { onChange: () => void }) {
  const client = useQueryClient()
  const toast = useToast()
  const [moving, setMoving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const { data } = useQuery({ queryKey: ['keys-place'], queryFn: () => api<Answer>('/providers/keys'), staleTime: 15_000 })
  const place = data?.place
  if (!place) return null
  const inApp = Boolean(desktop())
  const { text, problem } = keysPlaceText(place, inApp)

  const move = async () => {
    setMoving(true)
    try {
      const answer = await api<Answer>('/providers/keys/move', { method: 'POST' })
      client.setQueryData(['keys-place'], answer)
      if (answer.place && !answer.place.left && !answer.place.leaving && !answer.place.reason && answer.place.kept) toast(`Your keys are in ${STORE_NAME[answer.place.kind]} now`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not move the keys.', 'danger')
      void client.invalidateQueries({ queryKey: ['keys-place'] })
    } finally {
      setMoving(false)
    }
  }
  const removeAll = async () => {
    try {
      const { note } = await api<{ note?: string }>('/providers/keys', { method: 'DELETE' })
      toast(note ? `The keys in Sir Code's database are removed. ${note}` : 'All keys removed', 'neutral', note ? { ms: 12_000 } : {})
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not remove the keys.', 'danger')
    }
    setRemoving(false)
    onChange()
  }

  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2.5 rounded-card border border-line bg-surface p-4 shadow-card">
      <KeyRound className="mt-0.5 size-4 shrink-0 text-muted" />
      <div className="min-w-0 flex-1 basis-64 text-[12.5px] leading-relaxed text-muted">
        <p>{text}</p>
        {problem && (
          <p className="mt-1 flex items-start gap-1.5 text-fg">
            <TriangleAlert className="mt-[3px] size-3.5 shrink-0 text-warning" />
            {problem}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {problem && (place.left > 0 || Boolean(place.leaving)) && (
          <Button size="sm" loading={moving} onClick={() => void move()}>
            Try again
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
          Remove all keys
        </Button>
      </div>
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => void removeAll()}
        title="Remove all keys?"
        description={`Every API key and sign-in under AI providers${inApp || place.kind === 'phone' || place.kind === 'cloud' ? ' and Search' : ''} is deleted, together with its connection. Chats stay. To use one again, connect it again.`}
        confirmLabel="Remove all"
      />
    </div>
  )
}
