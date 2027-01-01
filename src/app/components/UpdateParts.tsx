import { Download, RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { cx } from '../lib/cx'
import { desktop, type UpdateState } from '../lib/desktop'
import { RELEASES, hasUpdate, useUpdates, versionLabel } from '../lib/updates'
import { Switch } from './McpView'
import { SettingsIntro } from './SettingsIntro'
import { Badge, Button, ConfirmDialog } from './ui'

function RestartDialog({ version, open, onClose }: { version: string; open: boolean; onClose: () => void }) {
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title={`Install version ${versionLabel(version)} now?`}
      description="Sir Code closes, installs and opens again. A reply that is being written stops; you can continue it afterwards."
      confirmLabel="Restart and install"
      tone="primary"
      onConfirm={() => {
        onClose()
        void desktop()?.updates?.install()
      }}
    />
  )
}

/** Beside the account, only while there is a newer version. */
export function UpdateButton() {
  const update = useUpdates()
  const [asking, setAsking] = useState(false)
  if (!hasUpdate(update)) return null
  const label =
    update.status === 'downloading'
      ? `Downloading version ${versionLabel(update.latest!)}: ${update.percent}%`
      : update.status === 'ready'
        ? `Version ${versionLabel(update.latest!)} is ready to install`
        : `Version ${versionLabel(update.latest!)} is available`
  const act = () => {
    if (update.status === 'ready') setAsking(true)
    else if (!update.installed) window.open(RELEASES, '_blank')
    else if (update.status !== 'downloading') void desktop()?.updates?.download()
  }
  return (
    <>
      <span className="group/update relative shrink-0">
        <button type="button" aria-label={label} onClick={act} className="relative grid size-9 place-items-center rounded-control text-accent transition-colors hover:bg-surface">
          <Download className={cx('size-[18px]', update.status === 'downloading' && 'animate-pulse')} />
          {update.status === 'ready' && <span className="round absolute right-1.5 top-1.5 size-2 rounded-full bg-accent" />}
        </button>
        <span role="tooltip" className="pointer-events-none absolute bottom-full right-0 z-30 mb-1.5 hidden whitespace-nowrap rounded-tile bg-fg px-2.5 py-1.5 text-[12px] font-medium text-bg shadow-pop group-focus-within/update:block group-hover/update:block">
          {label}
        </span>
      </span>
      <RestartDialog version={update.latest} open={asking} onClose={() => setAsking(false)} />
    </>
  )
}

function statusLine(update: UpdateState): string {
  if (update.status === 'checking') return 'Looking for a new version…'
  if (update.status === 'error') return update.error
  if (update.status === 'downloading') return `Downloading… ${update.percent}%`
  if (update.status === 'ready') return update.auto && update.onQuit ? 'Downloaded. It is installed when you quit Sir Code, or now.' : 'Downloaded and ready to install.'
  if (update.status === 'available') {
    if (update.installed) return 'You can install it now.'
    return update.why === 'place' ? 'Sir Code cannot replace itself where it is now. Move it to the Applications folder or to one of your own, and it updates itself.' : 'This copy runs from its source folder. Download the installer to get updates by themselves.'
  }
  if (update.status === 'current') return 'You have the newest version.'
  return ''
}

/** Settings → Updates. */
export function UpdateSettings() {
  const update = useUpdates()
  const [asking, setAsking] = useState(false)
  const bridge = desktop()?.updates
  if (!update || !bridge) return null
  const newer = hasUpdate(update)
  const busy = update.status === 'checking' || update.status === 'downloading'
  return (
    <>
      <section>
        <SettingsIntro title="Updates" description="New versions come from Sir Code's releases on GitHub. Your chats and settings stay." />
        <div className="mt-3 rounded-card border border-line/70 bg-surface p-5 shadow-card">
          <div className="flex flex-wrap items-center gap-x-10 gap-y-3">
            <div>
              <p className="text-[12px] text-faint">Your version</p>
              <p className="text-[20px] font-semibold tabular-nums tracking-[-0.02em]">{versionLabel(update.version)}</p>
            </div>
            <div>
              <p className="text-[12px] text-faint">Newest version</p>
              <p className="flex items-center gap-2 text-[20px] font-semibold tabular-nums tracking-[-0.02em]">
                {update.latest ? versionLabel(update.latest) : '–'}
                {newer && <Badge tone="success">New</Badge>}
              </p>
            </div>
            <div className="ml-auto flex gap-2">
              <Button disabled={busy} onClick={() => void bridge.check()}>
                <RefreshCw className={cx(update.status === 'checking' && 'animate-spin')} />
                Check for updates
              </Button>
              {newer &&
                (update.status === 'ready' ? (
                  <Button variant="primary" onClick={() => setAsking(true)}>
                    Restart and install
                  </Button>
                ) : (
                  <Button variant="primary" disabled={busy} onClick={() => (update.installed ? void bridge.download() : window.open(RELEASES, '_blank'))}>
                    <Download />
                    {update.installed ? `Download ${versionLabel(update.latest!)}` : 'Open download page'}
                  </Button>
                ))}
            </div>
          </div>
          {update.status === 'downloading' && (
            <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-fg transition-[width] duration-300" style={{ width: `${update.percent}%` }} />
            </div>
          )}
          <p role="status" className={cx('mt-4 text-[12.5px]', update.status === 'error' ? 'text-danger' : 'text-muted')}>
            {statusLine(update)}
          </p>
          {newer && update.notes && (
            <div className="mt-4 border-t border-line pt-4">
              <p className="text-[13px] font-medium">What is new</p>
              <p className="scrollbar-thin mt-1.5 max-h-60 overflow-y-auto whitespace-pre-wrap text-[12.5px] leading-relaxed text-muted">{update.notes}</p>
            </div>
          )}
        </div>
        {update.installed && (
          <div className="mt-3 flex items-center gap-4 rounded-card border border-line/70 bg-surface p-4 shadow-card">
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-medium">Update automatically</p>
              <p className="mt-0.5 text-[12.5px] leading-relaxed text-faint">
                {update.onQuit ? 'Downloads new versions and installs them when you quit Sir Code.' : 'Downloads new versions. You start the installation, because the system asks for your password.'} Off: you only see that there is one, and install it yourself.
              </p>
            </div>
            <Switch label="Update automatically" on={update.auto} onChange={(on) => void bridge.setAuto(on)} />
          </div>
        )}
      </section>
      {newer && <RestartDialog version={update.latest} open={asking} onClose={() => setAsking(false)} />}
    </>
  )
}
