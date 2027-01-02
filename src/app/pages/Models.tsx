import { ArrowUpRight, Brain, Check, Cpu, Image as ImageIcon, Plus, Search, Zap } from 'lucide-react'
import { useDeferredValue, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import type { ModelInfo } from '../../shared/types'
import { ChatGptUnread, MissingModel } from '../components/ChatGptModels'
import { ProviderMark } from '../components/ProviderMark'
import { Button, Input, Spinner, useToast } from '../components/ui'
import { useModels } from '../lib/api'
import { byComputer } from '../lib/platform'
import { cx } from '../lib/cx'
import { MODEL_STORAGE_KEY, modelCountLabel, modelProviders, pickModel, whyNot } from '../lib/modelGroups'

const chip = 'inline-flex items-center gap-1 rounded-[6px] bg-surface-2 px-1.5 py-0.5 text-[10.5px] font-medium text-faint'

/** Every model this app can use, grouped by the provider that serves it. */
export function Models() {
  const { data, isLoading } = useModels()
  const toast = useToast()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [providerId, setProviderId] = useState<string | null>(null)
  const [defaultModel, setDefaultModel] = useState<string | null>(() => {
    try {
      return localStorage.getItem(MODEL_STORAGE_KEY)
    } catch {
      return null
    }
  })
  const query = useDeferredValue(search.trim().toLowerCase())
  const all = data?.items ?? []
  const allGroups = modelProviders(all)
  const groups = allGroups
    .map((group) => ({
      ...group,
      models: group.models.filter(
        (model) => !query || `${model.name} ${model.id} ${model.description}`.toLowerCase().includes(query),
      ),
    }))
    .filter((group) => group.models.length > 0)
  const active = groups.find((group) => group.id === providerId) ?? groups[0]
  // Before anything is chosen, new chats still start with one of these.
  const inUse = pickModel(defaultModel, all)
  const totalReady = all.filter((model) => model.available).length
  const providersReady = allGroups.filter((group) => group.models.some((model) => model.available)).length

  const useModel = (model: ModelInfo) => {
    if (!model.available) return
    try {
      localStorage.setItem(MODEL_STORAGE_KEY, model.id)
    } catch {
      /* the choice still applies until the page is closed */
    }
    setDefaultModel(model.id)
    toast(`${model.name} will be used for new chats`)
  }

  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-6 py-10 md:px-10">
        <header className="flex items-start gap-3.5">
          <span className="grid size-10 shrink-0 place-items-center rounded-[11px] border border-line/70 bg-surface text-muted shadow-card">
            <Cpu className="size-[18px]" />
          </span>
          <div className="min-w-0">
            <h1 className="text-[28px] font-semibold tracking-tight">Models</h1>
            <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-muted">
              Every model available from the built-in API, ChatGPT and the providers you connected. Choose a default for
              new chats, or change it per chat from the composer.
            </p>
          </div>
        </header>

        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-faint" aria-live="polite">
          <span>
            <strong className="font-semibold text-fg">{allGroups.length}</strong> {allGroups.length === 1 ? 'provider' : 'providers'}
          </span>
          <span>
            <strong className="font-semibold text-fg">{all.length}</strong> models
          </span>
          <span>
            <strong className="font-semibold text-fg">{totalReady}</strong> ready now
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className={cx('size-1.5 rounded-full', providersReady ? 'bg-success' : 'bg-line-strong')} />
            {providersReady ? `${providersReady} ${providersReady === 1 ? 'provider' : 'providers'} ready` : all.some((model) => model.notReady) ? 'No provider ready yet' : 'No API key yet'}
          </span>
        </div>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search providers or models"
              aria-label="Search models"
              className="h-10 pl-9 text-[13px]"
            />
          </div>
          {!byComputer() && (
            <Button className="shrink-0" onClick={() => navigate('/settings?tab=providers')}>
              <Plus /> Add provider
            </Button>
          )}
        </div>

        {(data?.chatgpt === 'unread' || data?.chatgpt === 'reading') && <ChatGptUnread list={data.chatgpt} className="mt-4" />}
        {/* The default for new chats, when it is gone. */}
        <MissingModel model={inUse} next="Choose another one here for new chats." className="mt-4 rounded-tile border border-line bg-surface px-3 py-2.5" />

        {isLoading && !data ? (
          <div className="grid place-items-center py-24">
            <Spinner className="size-5" />
          </div>
        ) : !allGroups.length ? (
          <div className="mt-8 rounded-card border border-dashed border-line px-6 py-12 text-center">
            <span className="mx-auto grid size-10 place-items-center rounded-tile bg-surface-2 text-faint">
              <Cpu className="size-4" />
            </span>
            <p className="mt-3 text-[13.5px] font-medium">No models yet</p>
            <p className="mt-1 text-[12.5px] text-faint">Connect an API key to add its models to this list.</p>
            {!byComputer() && (
              <Button className="mt-4" size="sm" onClick={() => navigate('/settings?tab=providers')}>
                <Plus /> Connect a provider
              </Button>
            )}
          </div>
        ) : (
          <div className="mt-7 md:grid md:grid-cols-[224px_minmax(0,1fr)] md:gap-7">
            <aside className="min-w-0 md:sticky md:top-6 md:self-start">
              <div className="mb-2 flex items-baseline justify-between gap-2 px-1">
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Providers</h2>
                <span className="text-[10.5px] tabular-nums text-faint">{groups.length}</span>
              </div>
              <div
                role="listbox"
                aria-label="Providers"
                className="scrollbar-thin -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 md:mx-0 md:max-h-[calc(100vh-14rem)] md:flex-col md:overflow-y-auto md:px-0"
              >
                {groups.map((group) => {
                  const ready = group.models.filter((model) => model.available).length
                  const chosen = active?.id === group.id
                  return (
                    <button
                      key={group.id}
                      type="button"
                      role="option"
                      aria-selected={chosen}
                      title={group.description}
                      onClick={() => setProviderId(group.id)}
                      className={cx(
                        'flex min-w-[196px] items-center gap-2.5 rounded-control border px-2 py-2 text-left transition-colors md:min-w-0 md:w-full',
                        chosen
                          ? 'border-line bg-surface text-fg shadow-card'
                          : 'border-transparent text-muted hover:bg-surface hover:text-fg',
                      )}
                    >
                      <ProviderMark kind={group.kind} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{group.name}</span>
                        <span className="flex items-center gap-1.5 text-[11px] text-faint">
                          <span className={cx('size-1.5 shrink-0 rounded-full', ready ? 'bg-success' : 'bg-line-strong')} />
                          {ready ? `${ready} of ${modelCountLabel(group.models.length)}` : whyNot(group.models[0]).sign}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
              {!byComputer() && <Link
                to="/settings?tab=providers"
                className="mt-2 hidden items-center gap-1 px-1 text-[11.5px] font-medium text-muted underline-offset-2 hover:text-fg hover:underline md:inline-flex"
              >
                Manage providers <ArrowUpRight className="size-3" />
              </Link>}
            </aside>

            <section className="mt-6 min-w-0 md:mt-0">
              {active ? (
                <>
                  <header className="flex items-start justify-between gap-3 border-b border-line pb-3">
                    <div className="min-w-0">
                      <h2 className="truncate text-[18px] font-semibold tracking-[-0.01em]">{active.name}</h2>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-faint">
                        {active.description} · {modelCountLabel(active.models.length)}
                      </p>
                    </div>
                    {active.models.every((model) => !model.available) && (
                      <span className="shrink-0 rounded-[6px] bg-warning-soft px-2 py-1 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-warning">
                        {whyNot(active.models[0]).sign}
                      </span>
                    )}
                  </header>

                  <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                    {active.models.map((model) => {
                      const isDefault = model.id === inUse
                      const detail =
                        model.description && model.description !== active.name
                          ? model.description
                          : `Available through ${active.name}`
                      return (
                        <article
                          key={model.id}
                          className={cx(
                            'flex min-w-0 flex-col rounded-card border bg-surface p-4 shadow-card',
                            isDefault ? 'border-line-strong ring-1 ring-line-strong' : 'border-line/80',
                            !model.available && 'opacity-70',
                          )}
                        >
                          <div className="flex items-start gap-2">
                            <div className="min-w-0 flex-1">
                              <h3 className="break-words text-[13.5px] font-semibold leading-snug" title={model.id}>
                                {model.name}
                              </h3>
                              <p className="mt-1 text-[12px] leading-relaxed text-muted">
                                {model.available ? detail : whyNot(model).text}
                              </p>
                            </div>
                            <Button
                              size="sm"
                              variant={isDefault ? 'primary' : 'secondary'}
                              disabled={!model.available}
                              aria-pressed={isDefault}
                              onClick={() => useModel(model)}
                              className="shrink-0"
                            >
                              {isDefault ? (
                                <>
                                  <Check /> Default
                                </>
                              ) : (
                                'Use'
                              )}
                            </Button>
                          </div>
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            <span className={cx(chip, model.available ? 'text-success' : 'text-warning')}>
                              {model.available ? 'Ready' : model.notReady ? whyNot(model).sign : 'No key'}
                            </span>
                            {model.free && <span className={cx(chip, 'text-success')}>Free</span>}
                            {model.isNew && <span className={cx(chip, 'text-accent')}>New</span>}
                            {model.images && (
                              <span className={chip}>
                                <ImageIcon className="size-3" /> Images
                              </span>
                            )}
                            {model.efforts.length > 0 && (
                              <span className={chip}>
                                <Brain className="size-3" /> Reasoning
                              </span>
                            )}
                            {model.multiplier > 1 && (
                              <span className={cx(chip, 'text-warning')} title="Price multiplier during busy hours (UTC)">
                                <Zap className="size-3" /> ×{model.multiplier} now
                              </span>
                            )}
                          </div>
                        </article>
                      )
                    })}
                  </div>
                </>
              ) : (
                <div className="rounded-card border border-dashed border-line px-6 py-12 text-center">
                  <p className="text-[13.5px] font-medium">No models match “{search.trim()}”</p>
                  <p className="mt-1 text-[12.5px] text-faint">Try another name, or clear the search.</p>
                  <Button className="mt-4" size="sm" onClick={() => setSearch('')}>
                    Clear search
                  </Button>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
