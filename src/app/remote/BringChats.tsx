import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { Button } from '../components/ui'
import { platform } from '../lib/platform'
import { bringChats, chatsIn, Halted, type Brought } from './bring'
import { connectCloud } from './cloud'
import type { RemoteConnection } from './connection'
import { connectPhone } from './phone'
import { useRemote } from './session'
import { guestSecret, isGuest, readCloud } from './store'

const NAMED = 5
const many = (chats: number) => `${chats} ${chats === 1 ? 'chat' : 'chats'}`

/** The side that the screens do not use now is opened for the time of the work. */
async function other(here: 'phone' | 'cloud'): Promise<RemoteConnection> {
  if (here === 'cloud') return connectPhone(await guestSecret())
  const account = await readCloud()
  if (!account) throw new Halted('You are not signed in any more.')
  return connectCloud(account)
}

/** Copies the chats of the guest on this phone into the account, from either of the two. `onCloud` leads there from the guest's side. */
export function BringChats({ onCloud }: { onCloud: () => void }) {
  const remote = useRemote()
  const client = useQueryClient()
  const kind = remote?.transport.kind
  const here = kind === 'phone' || kind === 'cloud' ? kind : null
  const [count, setCount] = useState<number | null>(null)
  const [guest, setGuest] = useState(false)
  const [step, setStep] = useState<[done: number, of: number] | null>(null)
  const [result, setResult] = useState<Brought | { problem: string } | null>(null)
  const stop = useRef<AbortController | null>(null)
  useEffect(() => {
    if (here === 'phone') void chatsIn(remote!.transport).then(setCount, () => {})
    if (here === 'cloud' && platform().agent) void isGuest().then(setGuest)
  }, [here])
  useEffect(() => () => stop.current?.abort(), [])
  if (!remote || !here || !(here === 'phone' ? count : guest)) return null

  const bring = async () => {
    const { signal } = (stop.current = new AbortController())
    setResult(null)
    setStep([0, 0])
    let second: RemoteConnection | undefined
    try {
      second = await other(here)
      if (!(await second.transport.ready!(AbortSignal.any([signal, AbortSignal.timeout(30_000)])))) throw new Halted(second.problem || (here === 'phone' ? 'The cloud cannot be reached. Check the internet connection.' : 'The chats on this phone could not be opened.'))
      const [from, to] = here === 'phone' ? [remote, second] : [second, remote]
      setResult(await bringChats(from.transport, to.transport, { onStep: (...at) => setStep(at), signal }))
      if (here === 'cloud') void client.invalidateQueries()
    } catch (error) {
      if (!signal.aborted) setResult({ problem: error instanceof Halted ? error.message : 'It did not work. Try again.' })
    } finally {
      second?.close()
      setStep(null)
    }
  }

  const made = result && !('problem' in result) ? result : null
  const again = result && (!made || made.left.length > 0)
  return (
    <div className="mt-4 rounded-card bg-surface p-5 shadow-card">
      <p className="text-[14px] font-medium">{made ? (made.chats ? `${many(made.chats)} ${made.chats === 1 ? 'is' : 'are'} in your account` : 'No chats came along') : here === 'phone' ? `Bring your ${count === 1 ? 'chat' : `${count} chats`} along?` : 'Bring the chats of the guest?'}</p>
      {step ? (
        <div className="mt-3" role="status">
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${step[1] ? (step[0] / step[1]) * 100 : 0}%` }} />
          </div>
          <p className="mt-2 text-[12.5px] tabular-nums text-muted">{step[1] ? `${step[0]} of ${step[1]}. ` : 'Starting. '}Keep this page open.</p>
        </div>
      ) : result === null ? (
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          {here === 'phone' ? `${count === 1 ? 'It is' : 'They are'} only on this phone now.` : 'You also use Sir Code as a guest, with chats that are only on this phone.'} A copy goes into your account, with pictures, files and projects. AI keys, memory and settings do not come along, so connect an AI provider in the cloud too.
        </p>
      ) : 'problem' in result ? (
        <p role="alert" className="mt-1 text-[12.5px] leading-relaxed text-danger">
          {result.problem} What came already stays, and the next try goes on with the rest.
        </p>
      ) : (
        result.left.length > 0 && (
          <div className="mt-2 text-[12.5px] leading-relaxed">
            <p className="text-muted">These did not come along, and are still on this phone:</p>
            <ul className="mt-1.5 space-y-1.5">
              {result.left.slice(0, NAMED).map(({ name, why }, at) => (
                <li key={at} className="break-words">
                  <span className="font-medium">{name}</span> <span className="text-faint">{why}</span>
                </li>
              ))}
            </ul>
            {result.left.length > NAMED && <p className="mt-1.5 text-faint">And {result.left.length - NAMED} more.</p>}
          </div>
        )
      )}
      {!step && (here === 'phone' || !made || again) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {here === 'phone' && made && (
            <Button variant="primary" onClick={onCloud}>
              Go to the cloud
            </Button>
          )}
          {(!made || again) && (
            <Button variant={made ? 'secondary' : 'primary'} onClick={() => void bring()}>
              {again ? 'Try again' : 'Bring along'}
            </Button>
          )}
          {here === 'phone' && !made && <Button onClick={onCloud}>Not now</Button>}
        </div>
      )}
    </div>
  )
}
