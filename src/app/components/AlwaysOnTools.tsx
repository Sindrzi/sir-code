import { Layers } from 'lucide-react'

import { useSaveSettings, useSettings, useToolCatalog } from '../lib/api'
import { cx } from '../lib/cx'
import { SettingsIntro } from './SettingsIntro'
import { Spinner, useToast } from './ui'

/** Settings → General: tool categories the agent has from the first message. */
export function AlwaysOnTools() {
  const toast = useToast()
  const { data: catalog } = useToolCatalog()
  const { data: settings } = useSettings()
  const save = useSaveSettings()
  const pinned = settings?.pinnedTools ?? []
  const categories = (catalog?.items ?? []).filter((category) => !category.parent)
  const sizeOf = (id: string) =>
    (catalog?.items ?? []).filter((item) => item.id === id || item.parent === id).reduce((most, item) => Math.max(most, item.count), 0)

  const toggle = (id: string) => {
    const next = pinned.includes(id) ? pinned.filter((item) => item !== id) : [...pinned, id]
    save.mutate(
      { pinnedTools: next },
      {
        onSuccess: () => toast(next.includes(id) ? 'Category pinned' : 'Category unpinned'),
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the pinned tools', 'danger'),
      },
    )
  }

  const smart = settings?.smartToolSearch ?? true
  const toggleSmart = () =>
    save.mutate(
      { smartToolSearch: !smart },
      {
        onSuccess: () => toast(smart ? 'Smart tool search off' : 'Smart tool search on'),
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save smart tool search', 'danger'),
      },
    )

  return (
    <section>
      <SettingsIntro
        Icon={Layers}
        title="Always-on tools"
        description="Pinned categories are in every chat from the first message; the rest open when the agent needs them."
      />
      <div className="mt-3 flex items-center gap-4 rounded-card bg-surface px-4 py-3 shadow-card">
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium">Smart tool search</p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-faint">
            Finds tools by meaning with a small local model (about 23 MB, downloaded on first use). When it is off or slow, search matches words only.
          </p>
        </div>
        <Switch on={smart} label="Smart tool search" onToggle={toggleSmart} disabled={!settings || save.isPending} />
      </div>
      <div className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
        {!catalog || !settings ? (
          <div className="grid place-items-center py-6">
            <Spinner className="size-5" />
          </div>
        ) : (
          categories.map((category) => {
            const on = pinned.includes(category.id)
            const count = sizeOf(category.id)
            return (
              <div key={category.id} className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium">
                    {category.name}
                    <span className="ml-2 text-[12px] font-normal text-faint">
                      {count} tool{count === 1 ? '' : 's'}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-faint">{category.description}</p>
                </div>
                <Switch on={on} label={`Always load ${category.name}`} onToggle={() => toggle(category.id)} disabled={save.isPending} />
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}

function Switch({ on, label, onToggle, disabled }: { on: boolean; label: string; onToggle: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      disabled={disabled}
      className={cx('relative h-5 w-9 shrink-0 rounded-full transition-colors', on ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong')}
    >
      <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', on ? 'left-[18px]' : 'left-0.5')} />
    </button>
  )
}
