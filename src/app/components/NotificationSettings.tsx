import { Bell } from 'lucide-react'
import { useEffect, useState } from 'react'

import { cx } from '../lib/cx'
import { desktop, type NotificationResult, type NotificationSettings as Switches } from '../lib/desktop'
import { SettingsIntro } from './SettingsIntro'
import { Button, useToast } from './ui'

const ROWS: { key: keyof Switches; name: string; description: string }[] = [
  { key: 'done', name: 'Finished', description: 'The agent finished its reply.' },
  { key: 'error', name: 'Error', description: 'The agent stopped because of an error, for example when credits run out.' },
  { key: 'needsYou', name: 'Needs you', description: 'The agent asks a question or needs your permission to go on.' },
]

/** Which automatic notifications the desktop app shows, and a test one. */
export function NotificationSettings() {
  const bridge = desktop()?.notifications
  const toast = useToast()
  const [settings, setSettings] = useState<Switches | null>(null)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<NotificationResult | null>(null)
  useEffect(() => {
    void desktop()?.notifications?.get().then(setSettings)
  }, [])
  const toggle = async (key: keyof Switches) => {
    if (!bridge || !settings) return
    try {
      setSettings(await bridge.save({ [key]: !settings[key] }))
    } catch {
      toast('The notification setting could not be saved.', 'danger')
    }
  }
  const test = async () => {
    if (!bridge) return
    setTesting(true)
    setResult(null)
    try {
      setResult(await bridge.test())
    } catch (error) {
      setResult({ shown: false, reason: error instanceof Error ? error.message : String(error) })
    } finally {
      setTesting(false)
    }
  }
  return (
    <section>
      <SettingsIntro
        Icon={Bell}
        title="Notifications"
        description="Sir Code tells you on its own when a chat needs your attention and you are not looking at it. A click on the notification opens the chat."
      />
      {bridge ? (
        <>
          <div className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
            {ROWS.map((row) => {
              const on = settings?.[row.key] ?? true
              return (
                <div key={row.key} className="flex items-center gap-4 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium">{row.name}</p>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-faint">{row.description}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={row.name}
                    disabled={!settings}
                    onClick={() => void toggle(row.key)}
                    className={cx('relative h-5 w-9 shrink-0 rounded-full transition-colors', on ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong')}
                  >
                    <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', on ? 'left-[18px]' : 'left-0.5')} />
                  </button>
                </div>
              )
            })}
          </div>
          <div className="mt-4">
            <Button variant="secondary" disabled={testing} onClick={() => void test()}>
              {testing ? 'Sending…' : 'Send a test notification'}
            </Button>
            {result && (
              <p role="status" className={cx('mt-2 max-w-[620px] text-[12.5px] leading-relaxed', result.via === 'system' ? 'text-muted' : 'text-danger')}>
                {result.via === 'system'
                  ? 'The system accepted the notification. If you did not see it, check that Do not disturb is off and that Sir Code is allowed in the system’s notification settings.'
                  : `The system did not accept the notification: ${result.reason ?? 'no reason given'}.${result.via === 'app' ? ' Sir Code shows its messages inside this window instead.' : ''}`}
              </p>
            )}
          </div>
        </>
      ) : (
        <p className="mt-3 rounded-card bg-surface px-4 py-3 text-[13px] text-muted shadow-card">Notifications are available in the desktop app.</p>
      )}
    </section>
  )
}
