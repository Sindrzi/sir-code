import { Laptop } from 'lucide-react'
import { useState } from 'react'

import { SettingsIntro } from '../components/SettingsIntro'
import { Badge, Button, ConfirmDialog, useToast } from '../components/ui'
import { forgetEverything, startOver, useRemote } from './session'

/** The computer this phone is connected to, and the way out. */
export function ComputerSettings() {
  const remote = useRemote()
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const [leaving, setLeaving] = useState(false)
  if (!remote) return null
  const online = remote.state === 'online'
  return (
    <section>
      <SettingsIntro title="Computer" description="Sir Code runs there. This phone shows it through an encrypted connection and keeps your last 20 opened chats for reading." />
      <div className="mt-3 flex items-center gap-3 rounded-card border border-line/70 bg-surface p-4 shadow-card">
        <Laptop className="size-5 shrink-0 text-muted" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-[14px] font-medium">{remote.computer}</p>
        <Badge tone={online ? 'success' : 'neutral'}>{online ? 'Connected' : remote.state === 'connecting' ? 'Connecting' : 'Away'}</Badge>
      </div>
      <p className="mt-3 text-[12.5px] leading-relaxed text-faint">AI providers, your instructions and the other settings are on the computer.</p>
      <Button variant="danger" className="mt-5" onClick={() => setAsking(true)}>
        Disconnect
      </Button>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Disconnect this phone?"
        description="The chats kept here and the key are deleted from the phone. Your chats stay on the computer. Remove the phone there too, in Settings → Phone."
        confirmLabel="Disconnect"
        loading={leaving}
        onConfirm={() => {
          setLeaving(true)
          void forgetEverything().then((whole) => {
            if (whole) return startOver()
            setLeaving(false)
            toast('The phone could not delete everything. Try again.', 'danger')
          })
        }}
      />
    </section>
  )
}
