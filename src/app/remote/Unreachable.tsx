import { useState } from 'react'

import { Button, ConfirmDialog, useToast } from '../components/ui'
import { ConnectionBar } from './ConnectionBar'
import { forgetEverything, startOver, useRemote } from './session'
import { PLACE } from './store'

/** The computer has not answered yet and nothing is kept here to show. */
export function Unreachable({ message }: { message: string }) {
  const remote = useRemote()
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const phone = remote?.transport.kind === 'phone'
  const away = phone && remote.state === 'computer-away'
  return (
    <div className="flex min-h-dvh flex-col">
      <ConnectionBar />
      <div className="grid flex-1 place-items-center p-6 text-center">
        <div className="max-w-xs">
          <h1 className="text-[20px] font-semibold tracking-tight">{phone ? (away ? 'Your chats did not open' : 'Opening your chats') : remote?.transport.kind === 'cloud' ? 'Waiting for the service' : `Waiting for ${remote?.computer ?? 'your computer'}`}</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-muted">{remote?.state === 'online' ? message : phone ? 'They are still on this phone.' : 'Your chats appear as soon as it is connected.'}</p>
          {away && (
            <div className="mt-6 flex flex-col gap-2">
              <Button variant="primary" onClick={remote.wake}>
                Try again
              </Button>
              <Button variant="ghost" onClick={() => setAsking(true)}>
                Delete everything and start over
              </Button>
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Delete everything on this phone?"
        description="All chats, files, keys and settings of the guest are deleted for good. There is no other copy of them."
        confirmLabel="Delete everything"
        loading={deleting}
        onConfirm={() => {
          setDeleting(true)
          void forgetEverything('phone').then((whole) => {
            if (whole) {
              localStorage.removeItem(PLACE)
              return startOver()
            }
            setDeleting(false)
            toast("The phone could not delete everything. Delete the app's data in the phone's settings.", 'danger')
          })
        }}
      />
    </div>
  )
}
