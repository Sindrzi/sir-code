import { Cloud, FolderSync, HardDrive, Server, Wifi, type LucideIcon } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'

import { cx } from '../lib/cx'
import { desktop, type SyncPlace, type SyncStatus } from '../lib/desktop'
import { timeOfDay } from '../lib/format'
import { reason, useSync } from '../lib/sync'
import { Switch } from './McpView'
import { SettingsIntro } from './SettingsIntro'
import { Button, ConfirmDialog, Input, useToast } from './ui'

type Kind = Exclude<SyncPlace['kind'], 'account'>
type Field = { name: string; label: string; placeholder?: string; secret?: boolean; optional?: boolean }

const PASSWORD: Field = { name: 'password', label: 'Password for the chats', secret: true }
const PLACES: { kind: Kind; name: string; description: string; Icon: LucideIcon; fields: Field[]; button: string }[] = [
  { kind: 'host', name: 'Wi-Fi: this computer keeps the chats', description: 'The others get them from here while both are on, in the same network. No cloud and no account.', Icon: Wifi, fields: [], button: 'Show the code' },
  {
    kind: 'join',
    name: 'Wi-Fi: another computer keeps them',
    description: 'Enter the code that computer shows in Settings → Sync.',
    Icon: Wifi,
    fields: [
      { name: 'code', label: 'Code', placeholder: 'ABCD-EFGH-2345' },
      { name: 'address', label: 'Its address, only if it is not found', placeholder: '192.168.1.20', optional: true },
    ],
    button: 'Connect',
  },
  { kind: 'folder', name: 'A folder, also of Google Drive, OneDrive, iCloud or Dropbox', description: 'Choose a folder that the program of your cloud keeps the same on all your computers.', Icon: FolderSync, fields: [{ name: 'folder', label: 'Folder' }, PASSWORD], button: 'Connect' },
  {
    kind: 'webdav',
    name: 'WebDAV, as in Nextcloud',
    description: 'The address is in the files settings of Nextcloud. Use an app password, not your main one.',
    Icon: Server,
    fields: [
      { name: 'url', label: 'Address', placeholder: 'https://cloud.example.com/remote.php/dav/files/me' },
      { name: 'user', label: 'User name' },
      { name: 'login', label: 'App password', secret: true },
      PASSWORD,
    ],
    button: 'Connect',
  },
  {
    kind: 's3',
    name: 'S3 storage, as Cloudflare R2',
    description: 'A bucket of your own, with a key that may read and write in it.',
    Icon: HardDrive,
    fields: [
      { name: 'endpoint', label: 'Endpoint', placeholder: 'https://<account>.r2.cloudflarestorage.com' },
      { name: 'bucket', label: 'Bucket' },
      { name: 'region', label: 'Region', placeholder: 'auto', optional: true },
      { name: 'accessKey', label: 'Access key' },
      { name: 'secretKey', label: 'Secret key', secret: true },
      PASSWORD,
    ],
    button: 'Connect',
  },
]
const NAMES: Record<SyncPlace['kind'], string> = { account: 'Your account', host: 'Wi-Fi, kept on this computer', join: 'Wi-Fi, kept on another computer', folder: 'A folder', webdav: 'WebDAV', s3: 'S3 storage' }

/** Having the same chats on several computers. */
export function SyncSettings() {
  const toast = useToast()
  const status = useSync()
  const [busy, setBusy] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const sync = desktop()?.sync
  if (!sync || !status) return null
  const { place } = status

  const act = async (what: string, value?: unknown) => {
    setBusy(true)
    try {
      await sync.act(what, value)
      return true
    } catch (error) {
      toast(reason(error), 'danger')
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <SettingsIntro
        title="Sync"
        description="The same chats on all your computers, with the pictures in them. API keys, secrets, permissions and the files of your projects never leave this computer."
      />
      {place ? (
        <>
          <div className="mt-4 divide-y divide-line rounded-card bg-surface shadow-card">
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Cloud className="size-4 shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium">{NAMES[place.kind]}</p>
                {place.kind !== 'host' && <p className="truncate text-[12px] text-faint">{place.label}</p>}
                <p role="status" className={cx('mt-0.5 text-[12px] leading-relaxed', status.state === 'problem' ? 'text-danger' : 'text-faint')}>
                  {stateLine(status)}
                </p>
              </div>
              <Button loading={busy || status.state === 'working'} disabled={status.paused} onClick={() => void act('now')}>
                Sync now
              </Button>
            </div>
            <div className="flex items-center gap-4 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium">Keep the chats the same</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-faint">Every minute while Sir Code is open. A chat that is working waits until it is done.</p>
              </div>
              <Switch label="Keep the chats the same" on={!status.paused} disabled={busy} onChange={(on) => void act('pause', !on)} />
            </div>
          </div>

          {place.kind === 'host' && place.code && (
            <div className="mt-4 rounded-card bg-surface p-5 shadow-card">
              <p className="text-[13.5px] font-medium">Code for your other computers</p>
              <p className="mt-3 select-all font-mono text-[24px] tracking-[0.08em]">{place.code}</p>
              <p className="mt-3 max-w-[520px] text-[12.5px] leading-relaxed text-muted">
                On the other computer open Settings → Sync → Wi-Fi: another computer keeps them, and enter it there. Who has this code can read your chats, so show it to nobody else. Sir Code opens port {place.port} for
                this; if Windows asks about the firewall, allow it on private networks.
              </p>
            </div>
          )}

          {place.kind === 'account' ? (
            <p className="mt-3 text-[12.5px] text-faint">Devices, room and signing out are in Settings → Account.</p>
          ) : (
            <div className="mt-4">
              <Button onClick={() => setLeaving(true)}>Disconnect</Button>
            </div>
          )}
          <ConfirmDialog
            open={leaving}
            onClose={() => setLeaving(false)}
            onConfirm={() => void act('disconnect').then((done) => done && setLeaving(false))}
            title="Disconnect?"
            description={place.kind === 'host' ? 'The chats stay on every computer, but no longer follow each other. The code stops working.' : 'The chats stay here and in that place, but no longer follow each other.'}
            confirmLabel="Disconnect"
            tone="primary"
            loading={busy}
          />
        </>
      ) : (
        <Places busy={busy} onConnect={(value) => act('connect', value)} />
      )}
    </section>
  )
}

function stateLine({ state, message, last, paused, waiting }: SyncStatus): string {
  if (paused) return 'Paused.'
  if (state === 'problem') return message
  if (state === 'working') return 'Working…'
  if (!last) return 'Connected.'
  return `Up to date at ${timeOfDay(last)}.${waiting ? ` ${waiting === 1 ? 'One chat waits' : `${waiting} chats wait`} for the next round.` : ''}`
}

function Places({ busy, onConnect }: { busy: boolean; onConnect: (value: Record<string, string>) => Promise<boolean> }) {
  const [open, setOpen] = useState<Kind | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  return (
    <div className="mt-4 space-y-2">
      {PLACES.map(({ kind, name, description, Icon, fields, button }) => {
        const selected = open === kind
        const ready = fields.every((field) => field.optional || values[field.name]?.trim())
        return (
          <div key={kind} className={cx('rounded-card bg-surface shadow-card', selected && 'ring-1 ring-line-strong')}>
            <button
              type="button"
              aria-expanded={selected}
              onClick={() => {
                setOpen(selected ? null : kind)
                setValues({})
              }}
              className="flex w-full items-start gap-3 rounded-card px-4 py-3 text-left"
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium">{name}</span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-faint">{description}</span>
              </span>
            </button>
            {selected && (
              <form
                className="max-w-[460px] space-y-3 px-4 pb-4 pl-11"
                onSubmit={(event) => {
                  event.preventDefault()
                  void onConnect({ ...values, kind })
                }}
              >
                {fields.map((field) => (
                  <FieldRow key={field.name} field={field} value={values[field.name] ?? ''} onChange={(value) => setValues((old) => ({ ...old, [field.name]: value }))} />
                ))}
                {fields.includes(PASSWORD) && (
                  <p className="text-[12px] leading-relaxed text-faint">
                    The chats are encrypted with this password before they leave. Choose it on the first computer and enter the same one on the others. Nobody can bring it back if you forget it, but your chats stay on your
                    computers.
                  </p>
                )}
                <Button type="submit" variant="primary" loading={busy} disabled={!ready}>
                  {button}
                </Button>
              </form>
            )}
          </div>
        )
      })}
    </div>
  )
}

function FieldRow({ field, value, onChange }: { field: Field; value: string; onChange: (value: string) => void }) {
  const id = useId()
  const row = (input: ReactNode) => (
    <div>
      <label htmlFor={id} className="mb-1 block text-[12.5px] text-muted">
        {field.label}
      </label>
      {input}
    </div>
  )
  const input = (
    <Input id={id} type={field.secret ? 'password' : 'text'} autoComplete={field.secret ? 'new-password' : 'off'} spellCheck={false} placeholder={field.placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
  )
  if (field.name !== 'folder') return row(input)
  return row(
    <div className="flex gap-2">
      {input}
      <Button
        onClick={() =>
          void desktop()
            ?.pickFolder()
            .then((folder) => folder && onChange(folder))
        }
      >
        Browse…
      </Button>
    </div>,
  )
}
