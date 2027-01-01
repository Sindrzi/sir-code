import { Cloud, Laptop, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { SettingsIntro } from '../components/SettingsIntro'
import { Badge, Button, ConfirmDialog, useToast } from '../components/ui'
import { forgetEverything, startOver, useRemote } from './session'
import { readCloud, readComputer, writePlace, type Place } from './store'

const COMPUTER = 'With your files and programs, while the computer is on. This phone shows it through an encrypted connection and keeps your last 20 opened chats for reading.'
const CLOUD = 'Without a computer. Chats, searching the web, pictures, documents and short programs.'

/** Where Sir Code works for this phone, and the way from one place to the other. */
export function PlaceSettings() {
  const remote = useRemote()
  const toast = useToast()
  const [kept, setKept] = useState<{ cloud: string | null; computer: string | null }>()
  const [asking, setAsking] = useState(false)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => void Promise.all([readCloud(), readComputer()]).then(([cloud, computer]) => setKept({ cloud: cloud && (cloud.account.email || cloud.account.name || 'Your account'), computer: computer?.computer ?? null })), [])
  if (!remote || !kept) return null
  const here: Place = remote.transport.kind === 'cloud' ? 'cloud' : 'computer'
  const online = remote.state === 'online'
  const go = (place: Place) => {
    writePlace(place)
    startOver()
  }
  const row = (place: Place, Icon: LucideIcon, name: string, about: string, connect: string) => (
    <li className="flex flex-wrap items-center gap-3 p-4">
      <Icon className="size-5 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-[14px] font-medium">{name}</p>
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-faint">{about}</p>
      </div>
      {here === place ? (
        <Badge tone={online ? 'success' : 'neutral'}>{online ? 'In use' : remote.state === 'connecting' ? 'Connecting' : place === 'cloud' ? 'Not reached' : 'Away'}</Badge>
      ) : (
        <Button onClick={() => go(place)}>{kept[place] ? 'Use' : connect}</Button>
      )}
    </li>
  )
  return (
    <section>
      <SettingsIntro title="Where it works" description="Sir Code works in the cloud or on your computer. You can have both and change at any time." />
      <ul className="mt-3 divide-y divide-line rounded-card border border-line/70 bg-surface shadow-card">
        {row('cloud', Cloud, 'In the cloud', kept.cloud ? `${kept.cloud}. ${CLOUD}` : CLOUD, 'Sign in')}
        {row('computer', Laptop, kept.computer ?? 'On your computer', COMPUTER, 'Connect')}
      </ul>
      {here === 'computer' && (
        <>
          <p className="mt-3 text-[12.5px] leading-relaxed text-faint">AI providers, your instructions and the other settings are on the computer.</p>
          <Button variant="danger" className="mt-5" onClick={() => setAsking(true)}>
            Disconnect
          </Button>
        </>
      )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Disconnect this phone?"
        description="The chats kept here and the key are deleted from the phone. Your chats stay on the computer. Remove the phone there too, in Settings → Phone."
        confirmLabel="Disconnect"
        loading={leaving}
        onConfirm={() => {
          setLeaving(true)
          void forgetEverything('computer').then((whole) => {
            if (whole) return kept.cloud ? go('cloud') : startOver()
            setLeaving(false)
            toast('The phone could not delete everything. Try again.', 'danger')
          })
        }}
      />
    </section>
  )
}
