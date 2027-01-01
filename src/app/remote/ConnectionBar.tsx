import { CloudOff, WifiOff } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Spinner } from '../components/ui'
import type { Transport } from '../../shared/transport'
import { useRemote } from './session'

const AWAY = 'Your computer is off or Sir Code is closed'
const CONNECTING: Partial<Record<Transport['kind'], string>> = { cloud: 'Connecting…', phone: 'Opening your chats…' }

/** Says when the computer cannot be reached. Shows nothing while it can, and never on the computer. */
export function ConnectionBar() {
  const remote = useRemote()
  const state = remote?.state
  // Most gaps are over in a moment; a bar for each would only flicker.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (state !== 'connecting') return
    const timer = setTimeout(() => setSlow(true), 1_000)
    return () => clearTimeout(timer)
  }, [state])
  if (!remote || state === 'online' || state === 'refused' || state === 'removed' || (state === 'connecting' && !slow)) return null
  // An agent in this phone needs no network to show its chats.
  const offline = !navigator.onLine && remote.transport.kind !== 'phone'
  const { kind } = remote.transport
  const Icon = offline ? WifiOff : CloudOff
  return (
    <div role="status" className="flex min-h-10 shrink-0 items-center gap-2 border-b border-line/60 bg-warning-soft px-4 py-1.5 text-[12.5px] leading-snug text-warning">
      {state === 'connecting' ? <Spinner className="size-3.5 shrink-0" /> : <Icon className="size-4 shrink-0" aria-hidden />}
      <span className="min-w-0 flex-1">{state === 'connecting' ? CONNECTING[kind] ?? 'Connecting to your computer…' : offline ? 'This phone is offline' : remote.problem || (kind === 'cloud' ? 'Sir Code’s service cannot be reached' : AWAY)}</span>
      {state === 'computer-away' && (
        <button type="button" onClick={remote.wake} className="-my-1.5 shrink-0 py-2 font-medium underline underline-offset-2">
          Try again
        </button>
      )}
    </div>
  )
}
