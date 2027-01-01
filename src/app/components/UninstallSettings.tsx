import { useEffect, useState } from 'react'

import { desktop } from '../lib/desktop'
import { Button, Dialog, useToast } from './ui'

const DATA = [
  { id: 'chats', label: 'Chats, projects, memory and your profile' },
  { id: 'settings', label: 'Settings and the sign-ins of the built-in browser' },
  { id: 'keys', label: 'API keys and secrets' },
  { id: 'models', label: 'Downloaded speech and search models' },
] as const
type Kind = (typeof DATA)[number]['id']

/** In Settings, Data: on Windows the system uninstalls, on a Mac and on Linux the app does it itself. */
export function UninstallSettings() {
  const toast = useToast()
  const [kind, setKind] = useState<'mac' | 'appimage' | 'deb' | null>(null)
  const [open, setOpen] = useState(false)
  const [kept, setKept] = useState<readonly Kind[]>(DATA.map(({ id }) => id))
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void desktop()?.uninstall?.kind().then(setKind)
  }, [])
  if (!kind) return null
  const removed = DATA.filter(({ id }) => !kept.includes(id))
  const uninstall = async () => {
    setBusy(true)
    const started = await desktop()!.uninstall!.run(removed.map(({ id }) => id)).catch(() => false)
    if (started) return
    setBusy(false)
    toast('Sir Code could not be uninstalled.', 'danger')
  }
  return (
    <>
      <div className="mt-3 flex items-center justify-between gap-4 rounded-card border border-line/70 bg-surface p-4 shadow-card">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium">Uninstall Sir Code</p>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-faint">
            {kind === 'deb' ? 'Removes the program; the system asks for your password.' : 'Moves the program to the trash.'} You choose what stays on this computer.
          </p>
        </div>
        <Button onClick={() => setOpen(true)}>Uninstall…</Button>
      </div>
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title="What should stay on this computer?"
        description="Sir Code closes and is removed. Clear a box to delete that too."
        footer={
          <>
            <Button disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => void uninstall()}>
              {removed.length ? 'Delete and uninstall' : 'Uninstall'}
            </Button>
          </>
        }
      >
        <div className="grid gap-2.5">
          {DATA.map(({ id, label }) => (
            <label key={id} className="flex items-center gap-2.5 text-[13.5px]">
              <input type="checkbox" className="size-4 accent-accent" checked={kept.includes(id)} onChange={(event) => setKept(event.target.checked ? [...kept, id] : kept.filter((one) => one !== id))} />
              {label}
            </label>
          ))}
        </div>
        <p className="mt-4 text-[12.5px] leading-relaxed text-faint">What stays is there again when you install Sir Code later. Your own files, also those in the Sir Code Workspace folder, are never deleted.</p>
        <p role="status" className="mt-2 min-h-5 text-[12.5px] text-danger">{removed.length ? 'What you cleared is deleted for good.' : ''}</p>
      </Dialog>
    </>
  )
}
