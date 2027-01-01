import { useQueryClient } from '@tanstack/react-query'
import { CloudOff, Unplug } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button, Spinner } from '../components/ui'
import { platform } from '../lib/platform'
import { connectCloud, phoneAccount } from './cloud'
import { connectRemote } from './connection'
import type { Link } from './link'
import { connectPhone } from './phone'
import { Page, PairScreen } from './PairScreen'
import { attach, forgetEverything, openCopies, startOver, useRemote } from './session'
import { StartScreen } from './StartScreen'
import { databaseShelf, guestSecret, isGuest, readCloud, readComputer, readPlace, writePlace, type CloudSaved, type Place, type Saved } from './store'

const wide = 'h-12 w-full text-[15px]'

/** What the phone has to work with, and what it shows instead while it has nothing. */
type Shown = { at: 'opening' } | { at: 'start' } | { at: 'pair' } | { at: 'chats'; place: Place }

/** Stands before the app on a phone: first this phone itself, the cloud or a computer, then its chats. */
export default function PhoneGate({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [shown, setShown] = useState<Shown>({ at: 'opening' })
  const remote = useRemote()
  const started = useRef(false)
  const [problem, setProblem] = useState('')

  async function show(place: Place, open: () => void) {
    writePlace(place)
    await openCopies(client, place)
    open()
    setShown({ at: 'chats', place })
  }
  async function toComputer(to: Saved, link?: Link) {
    // Copies left from an earlier computer are not this one's.
    if (link) await databaseShelf('computer').clear().catch(() => {})
    await show('computer', () => attach(client, connectRemote(to, { link }), to))
  }
  async function toCloud(to: CloudSaved, fresh = false) {
    if (fresh) await databaseShelf('cloud').clear().catch(() => {})
    await show('cloud', () => attach(client, connectCloud(to), null))
  }
  async function toPhone() {
    setProblem('')
    try {
      const secret = await guestSecret()
      await show('phone', () => attach(client, connectPhone(secret), null))
    } catch {
      setProblem("The phone's key store does not answer. Restart the phone and try again.")
      setShown({ at: 'start' })
    }
  }
  /** What there is already, for who turns back. */
  async function back() {
    const cloud = await readCloud()
    if (cloud) return toCloud(cloud)
    if (platform().agent && (await isGuest())) return toPhone()
    setShown({ at: 'start' })
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      const [cloud, computer] = await Promise.all([phoneAccount().open(), readComputer()])
      const place = readPlace() ?? (cloud ? 'cloud' : 'computer')
      if (place === 'phone' && platform().agent) return toPhone()
      if (place === 'cloud' && cloud) return toCloud(cloud)
      if (place === 'computer' && computer) return toComputer(computer)
      // The place was chosen in Settings and is not connected yet.
      setShown({ at: readPlace() === 'computer' ? 'pair' : 'start' })
    })()
  })

  const [left, setLeft] = useState(false)
  const place = shown.at === 'chats' ? shown.place : 'computer'
  const forget = async () => {
    const whole = await forgetEverything(place)
    setLeft(!whole)
    return whole
  }
  const removed = remote?.state === 'removed'
  useEffect(() => {
    if (!removed) return
    client.clear()
    void forget()
  }, [removed, client])

  if (shown.at === 'opening') {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner />
      </div>
    )
  }
  if (shown.at === 'pair') {
    return (
      <PairScreen
        onPaired={(next, link) => void toComputer(next, link)}
        onBack={() => void back()}
      />
    )
  }
  if (shown.at === 'start') {
    return (
      <StartScreen
        problem={problem}
        onGuest={platform().agent ? () => void toPhone() : undefined}
        onSignedIn={() => void readCloud().then((cloud) => cloud && toCloud(cloud, true))}
        onComputer={() => void readComputer().then((computer) => (computer ? toComputer(computer) : setShown({ at: 'pair' })))}
      />
    )
  }
  const stuck = left && <p role="alert" className="mt-4 text-[13px] leading-relaxed text-danger">The phone could not delete everything. Try again, or delete the app's data in the phone's settings.</p>
  if (removed) {
    const cloud = place === 'cloud'
    return (
      <Page icon={cloud ? <CloudOff /> : <Unplug />} title={cloud ? 'This phone was signed out' : 'This phone was removed'}>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">
          {cloud ? 'It was signed out on another device, or the account was deleted.' : 'Your computer no longer lets it in.'}
          {left ? '' : ' The chats kept on this phone are deleted.'}
        </p>
        {stuck}
        <Button variant="primary" className={`mt-7 ${wide}`} onClick={left ? () => void forget() : startOver}>
          {left ? 'Try again' : cloud ? 'Sign in again' : 'Connect again'}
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
