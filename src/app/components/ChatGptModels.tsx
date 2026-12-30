import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import type { ChatGptList, ChatGptModel } from '../../shared/types'
import { useModels, useRefreshModels } from '../lib/api'
import { cx } from '../lib/cx'
import { missingModel } from '../lib/modelGroups'
import { Button, useToast } from './ui'

/** Asks for the account's list again, and says why when there still is none. */
function TryAgain() {
  const refresh = useRefreshModels()
  const toast = useToast()
  return (
    <Button size="sm" loading={refresh.isPending} onClick={() => refresh.mutate(true, { onSuccess: ({ problem }) => problem && toast(problem, 'danger'), onError: (error) => toast(error.message, 'danger') })}>
      Try again
    </Button>
  )
}

/** Stands where the ChatGPT models would be while there are none to choose. */
export function ChatGptUnread({ list = 'unread', className }: { list?: ChatGptList; className?: string }) {
  if (list === 'reading') return <p role="status" className={cx('text-[12.5px] leading-relaxed text-muted', className)}>Reading the models of your ChatGPT account…</p>
  if (list === 'off') return null
  return (
    <div role="status" className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-tile bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed text-fg', className)}>
      <span className="min-w-0 flex-1 basis-48">{list === 'read' ? 'OpenAI lists no models for your ChatGPT account.' : 'You are signed in with ChatGPT, but the models of your account could not be read.'}</span>
      <TryAgain />
    </div>
  )
}

/** Says that the chosen ChatGPT model is gone, with the way to another one. Nothing while it is there. */
export function MissingModel({ model, onChoose, next, className }: { model: string; onChoose?: () => void; /** What to do, where there is no button for it. */ next?: string; className?: string }) {
  const { data } = useModels()
  const line = missingModel(model, data)
  if (!line) return null
  return (
    <div role="status" className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] leading-relaxed text-fg', className)}>
      <span className="flex min-w-0 flex-1 basis-48 items-start gap-1.5">
        <TriangleAlert className="mt-[3px] size-3.5 shrink-0 text-warning" />
        <span className="min-w-0 break-words">{next ? `${line} ${next}` : line}</span>
      </span>
      {data?.chatgpt === 'unread' && <TryAgain />}
      {onChoose && (
        <Button size="sm" onClick={onChoose}>
          Choose another model
        </Button>
      )}
    </div>
  )
}

const NAMED = 5
/** The names of the account's models: the first few, and the rest on a click. */
export function ChatGptNames({ models }: { models: ChatGptModel[] }) {
  const [all, setAll] = useState(false)
  const names = models.map((model) => model.name ?? model.id)
  const more = names.length - NAMED
  return (
    <>
      Models on your ChatGPT plan: {(all ? names : names.slice(0, NAMED)).join(', ')}
      {more > 0 && !all ? (
        <>
          {' and '}
          <button type="button" onClick={() => setAll(true)} className="underline underline-offset-2 hover:text-fg">
            {more} more
          </button>
        </>
      ) : null}
      .
    </>
  )
}
