import { Laptop, Smartphone } from 'lucide-react'
import { useEffect, useState } from 'react'

import { accountDoor } from '../lib/accountDoor'
import { formatSize, type AccountPage } from '../lib/desktop'
import { dayGroup } from '../lib/format'
import { isPhone } from '../lib/platform'
import { reason, useSync } from '../lib/sync'
import { inPhone } from '../lib/transport'
import { BringChats } from '../remote/BringChats'
import { chatsIn } from '../remote/bring'
import { forgetEverything, startOver, useRemote } from '../remote/session'
import { writePlace } from '../remote/store'
import { SettingsIntro } from './SettingsIntro'
import { SignIn, useSignInOptions } from './SignIn'
import { Button, ConfirmDialog, useToast } from './ui'

const WAY: Record<string, string> = { google: 'Google', apple: 'Apple', email: 'e-mail' }
const day = (at: number) => {
  const name = dayGroup(at)
  return name === 'Today' || name === 'Yesterday' ? name.toLowerCase() : new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** Guest or an account: who the chats in the cloud belong to. */
export function AccountSettings() {
  const toast = useToast()
  const status = useSync()
  const options = useSignInOptions()
  const remote = useRemote()
  const [page, setPage] = useState<AccountPage | null>(null)
  const [asking, setAsking] = useState<'out' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const account = status?.account ?? null
  const id = account?.id
  useEffect(() => {
    setPage(null)
    if (id) void accountDoor()?.act<AccountPage>('about').then(setPage, () => {})
  }, [id])
  const sync = accountDoor()
  if (!sync || !status) return null

  const act = async (what: string, value?: unknown) => {
    setBusy(true)
    try {
      await sync.act(what, value)
      setAsking(null)
      return true
    } catch (error) {
      toast(reason(error), 'danger')
      return false
    } finally {
      setBusy(false)
    }
  }

  const inTheCloud = () => {
    writePlace('cloud')
    startOver()
  }
  /** A guest with chats stays, and is asked about them first. */
  const signedIn = async () => {
    if (!inPhone() || !(await chatsIn(remote!.transport).catch(() => 0))) inTheCloud()
  }
  /** A phone has nothing to show without its account. */
  const left = () => {
    if (isPhone()) void forgetEverything('cloud').then(startOver)
  }

  if (!account) {
    return (
      <section>
        <SettingsIntro title="Account" description={
            isPhone()
              ? 'You use Sir Code as a guest: your chats are on this phone only. With an account the agent works in the cloud, and its chats are the same on every device you sign in on. The chats you have here can come along, and you can change between the two at any time.'
              : 'You use Sir Code as a guest: your chats are on this computer only. With an account they are also in the cloud, and the same on every device you sign in on. All chats you have here come along.'
          } />
        <div className="mt-4 rounded-card bg-surface p-5 shadow-card">{options ? <SignIn options={options} onDone={({ account: made }) => (isPhone() ? void signedIn() : toast(`Signed in${made?.email ? ` as ${made.email}` : ''}`))} /> : <p className="text-[13px] text-faint">Looking…</p>}</div>
        {!isPhone() && <p className="mt-3 text-[12.5px] leading-relaxed text-faint">Without an account you can still have the same chats on your computers: over Wi-Fi or in a cloud of your own, in Settings → Sync.</p>}
      </section>
    )
  }
  return (
    <section>
      <SettingsIntro title="Account" description={inPhone() ? 'You are signed in, and use Sir Code as a guest on this phone now. The chats of the account are in the cloud: change to it in Settings → Where it works.' : isPhone() ? 'Your chats are in the cloud and the same on every device you sign in on. What you add in AI providers here is for the agent in the cloud; your computers have their own.' : 'Your chats are in the cloud and the same on every device you sign in on. API keys, files and secrets stay on each computer.'} />
      <BringChats onCloud={inTheCloud} />
      <div className="mt-4 divide-y divide-line rounded-card bg-surface shadow-card">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13.5px] font-medium">{account.name || account.email || 'Your account'}</p>
            {account.name && <p className="truncate text-[12px] text-faint">{account.email}</p>}
          </div>
          <Button onClick={() => setAsking('out')}>Sign out</Button>
        </div>
        {page && (
          <div className="px-4 py-3">
            <div className="flex justify-between text-[12.5px] text-muted">
              <span>Chats in the cloud</span>
              <span className="tabular-nums">
                {formatSize(page.used)} of {formatSize(page.room)}
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-fg" style={{ width: `${Math.min(100, (page.used / page.room) * 100)}%` }} />
            </div>
          </div>
        )}
      </div>

      {page && (
        <div className="mt-8">
          <SettingsIntro title="Your devices" description="A device you sign out keeps the chats it has, and gets no new ones." />
          <ul className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
            {page.devices.map((device) => (
              <li key={device.id} className="flex items-center gap-3 px-4 py-3">
                {/phone|^i(?:Phone|Pad)|^Pixel|^SM-/i.test(device.name) ? <Smartphone className="size-4 shrink-0 text-muted" /> : <Laptop className="size-4 shrink-0 text-muted" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium">{device.name}</p>
                  <p className="mt-0.5 text-[12px] text-faint">
                    {device.here ? (isPhone() ? 'This phone' : 'This computer') : `Last seen ${day(device.seen)}`} · with {WAY[device.way] ?? device.way}
                  </p>
                </div>
                {!device.here && (
                  <Button size="sm" disabled={busy} onClick={() => void act('signOut', device.id).then((done) => done && setPage({ ...page, devices: page.devices.filter((entry) => entry !== device) }))}>
                    Sign out
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-8 flex flex-wrap items-center gap-4 rounded-card bg-surface px-4 py-3 shadow-card">
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium">Delete the account</p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-faint">Removes it, all chats in the cloud and the keys and files of the agent there. What is on your computers stays.</p>
        </div>
        <Button variant="danger" onClick={() => setAsking('delete')}>
          Delete
        </Button>
      </div>

      <ConfirmDialog
        open={asking === 'out'}
        onClose={() => setAsking(null)}
        onConfirm={() => void act('signOut').then((done) => done && left())}
        title="Sign out?"
        description={isPhone() ? 'Your chats stay in the cloud. This phone forgets them until you sign in again.' : 'Your chats stay on this computer and in the cloud, but no longer follow each other.'}
        confirmLabel="Sign out"
        tone="primary"
        loading={busy}
      />
      <ConfirmDialog
        open={asking === 'delete'}
        onClose={() => setAsking(null)}
        onConfirm={() => void act('deleteAccount').then((done) => done && (toast('The account is deleted'), left()))}
        title="Delete the account?"
        description="All chats in the cloud are removed for good and every device is signed out. The chats on your computers stay."
        confirmLabel="Delete account"
        loading={busy}
      />
    </section>
  )
}
