import { useEffect, useState } from 'react'

import { desktop, type BackgroundSettings as Switches } from '../lib/desktop'
import { Switch } from './McpView'
import { SettingsIntro } from './SettingsIntro'
import { useToast } from './ui'

const ROWS: { key: keyof Switches; name: string; description: string }[] = [
  { key: 'keep', name: 'Keep running when the window is closed', description: 'Chats, scheduled tasks, the phone and a voice conversation go on. Sir Code waits as an icon in the tray; quit it from there. Off: closing the window quits Sir Code.' },
  { key: 'notice', name: 'Say so when the window is closed', description: 'A notification with buttons to open Sir Code again or quit it.' },
  { key: 'login', name: 'Start with the computer', description: 'Starts in the tray, without a window, when you sign in.' },
]

/** What closing the window does. Only the desktop app has one. */
export function BackgroundSettings() {
  const bridge = desktop()?.background
  const toast = useToast()
  const [settings, setSettings] = useState<Switches | null>(null)
  useEffect(() => {
    void desktop()?.background?.get().then(setSettings)
  }, [])
  if (!bridge || !settings) return null
  const save = async (changes: Partial<Switches>) => {
    try {
      setSettings(await bridge.save(changes))
    } catch {
      toast('This could not be saved.', 'danger')
    }
  }
  return (
    <section className="mb-8">
      <SettingsIntro title="In the background" description="What happens when you close the window." />
      <div className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
        {ROWS.filter(({ key }) => settings[key] !== null).map(({ key, name, description }) => (
          <div key={key} className="flex items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-medium">{name}</p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-faint">{description}</p>
            </div>
            <Switch label={name} on={settings[key] === true} disabled={key === 'notice' && !settings.keep} onChange={(on) => void save({ [key]: on })} />
          </div>
        ))}
      </div>
    </section>
  )
}
