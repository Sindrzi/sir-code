import { Cloud, Laptop, Smartphone, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'

import { SettingsIntro } from '../components/SettingsIntro'
import { Badge, Button, ConfirmDialog, useToast } from '../components/ui'
import { forgetEverything, startOver, useRemote } from './session'
import { platform } from '../lib/platform'
import { isGuest, readCloud, readComputer, writePlace, PLACE, type Place } from './store'

const COMPUTER = 'With your files and programs, while the computer is on. This phone shows it through an encrypted connection and keeps your last 20 opened chats for reading.'
const PHONE = 'As a guest, with your own API keys. Your chats and keys stay on this phone, and there is no other copy of them. A reply can pause while the app is in the background.'
const CLOUD = 'Without a computer. Chats, searching the web, pictures, documents and short programs.'

/** Where Sir Code works for this phone, and the way from one place to the other. */
export function PlaceSettings() {
  const remote = useRemote()
  const toast = useToast()
  const navigate = useNavigate()
  const [kept, setKept] = useState<{ phone: string | null; cloud: string | null; computer: string | null }>()
  const [asking, setAsking] = useState(false)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => void Promise.all([isGuest(), readCloud(), readComputer()]).then(([guest, cloud, computer]) => setKept({ phone: guest ? 'Guest' : null, cloud: cloud && (cloud.account.email || cloud.account.name || 'Your account'), computer: computer?.computer ?? null })), [])
  if (!remote || !kept) return null
  const { kind } = remote.transport
  const here: Place = kind === 'cloud' || kind === 'phone' ? kind : 'computer'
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
        <Badge tone={online ? 'success' : 'neutral'}>{online ? 'In use' : remote.state === 'connecting' ? 'Connecting' : place === 'cloud' ? 'Not reached' : place === 'phone' ? 'Stopped' : 'Away'}</Badge>
      ) : (
        // A guest signs in where the chats can be brought along.
        <Button onClick={() => (place === 'cloud' && here === 'phone' && !kept.cloud ? void navigate('/settings?tab=account') : go(place))}>{kept[place] ? 'Use' : connect}</Button>
      )}
    </li>
  )
  return (
    <section>
      <SettingsIntro title="Where it works" description="You can have more than one and change at any time. Each has its own chats, keys and settings." />
      <ul className="mt-3 divide-y divide-line rounded-card border border-line/70 bg-surface shadow-card">
        {platform().agent && row('phone', Smartphone, 'On this phone', PHONE, 'Start')}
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
      {here === 'phone' && (
        <Button variant="danger" className="mt-5" onClick={() => setAsking(true)}>
          Delete everything on this phone
        </Button>
      )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title={here === 'phone' ? 'Delete everything on this phone?' : 'Disconnect this phone?'}
        description={
          here === 'phone'
            ? 'All chats, files, keys and settings of the guest are deleted for good. There is no other copy of them.'
            : 'The chats kept here and the key are deleted from the phone. Your chats stay on the computer. Remove the phone there too, in Settings → Phone.'
        }
        confirmLabel={here === 'phone' ? 'Delete everything' : 'Disconnect'}
        loading={leaving}
        onConfirm={() => {
          setLeaving(true)
          void forgetEverything(here).then((whole) => {
            const next = (['cloud', 'phone', 'computer'] as const).find((place) => place !== here && kept[place])
            if (whole) {
              if (next) return go(next)
              localStorage.removeItem(PLACE)
              return startOver()
            }
            setLeaving(false)
            toast('The phone could not delete everything. Try again.', 'danger')
          })
        }}
      />
    </section>
  )
}
