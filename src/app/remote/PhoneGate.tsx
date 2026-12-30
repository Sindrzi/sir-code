import { useQueryClient } from '@tanstack/react-query'
import { Unplug } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button, Spinner } from '../components/ui'
import { connectRemote } from './connection'
import type { Link } from './link'
import { Page, PairScreen } from './PairScreen'
import { attach, forgetEverything, openCopies, startOver, useRemote } from './session'
import { databaseShelf, readComputer, type Saved } from './store'

const wide = 'h-12 w-full text-[15px]'

/** Stands before the app on a phone: first a computer, then its chats. */
export default function PhoneGate({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [saved, setSaved] = useState<Saved | null | undefined>()
  const remote = useRemote()
  const started = useRef(false)

  async function connect(to: Saved, link?: Link) {
    // Copies left from an earlier computer are not this one's.
    if (link) await databaseShelf().clear().catch(() => {})
    await openCopies(client)
    attach(client, connectRemote(to, { link }), to)
    setSaved(to)
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    void readComputer().then((found) => (found ? connect(found) : setSaved(null)))
  })

  const [left, setLeft] = useState(false)
  const forget = async () => {
    const whole = await forgetEverything()
    setLeft(!whole)
    return whole
  }
  const removed = remote?.state === 'removed'
  useEffect(() => {
    if (!removed) return
    client.clear()
    void forget()
  }, [removed, client])

  if (saved === undefined) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner />
      </div>
    )
  }
  if (!saved) return <PairScreen onPaired={(next, link) => void connect(next, link)} />
  const stuck = left && <p role="alert" className="mt-4 text-[13px] leading-relaxed text-danger">The phone could not delete everything. Try again, or delete the app's data in the phone's settings.</p>
  if (removed) {
    return (
      <Page icon={<Unplug />} title="This phone was removed">
        <p className="mt-2 text-[14px] leading-relaxed text-muted">Your computer no longer lets it in.{left ? '' : ' The chats kept on this phone are deleted.'}</p>
        {stuck}
        <Button variant="primary" className={`mt-7 ${wide}`} onClick={left ? () => void forget() : startOver}>
          {left ? 'Try again' : 'Connect again'}
        </Button>
      </Page>
    )
  }
  if (remote?.state === 'refused') {
    return (
      <Page icon={<Unplug />} title="This computer does not accept this phone any more">
        <p className="mt-2 text-[14px] leading-relaxed text-muted">
          It may have been removed on {remote.computer}. Your saved chats are hidden and come back by themselves if the computer accepts this phone again.
        </p>
        {stuck}
        <Button variant="danger" className={`mt-7 ${wide}`} onClick={() => void forget().then((whole) => whole && startOver())}>
          Remove this connection and its saved chats
        </Button>
      </Page>
    )
  }
  return children
}
