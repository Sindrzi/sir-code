import { Check, ChevronDown, RefreshCw, Search, Star } from 'lucide-react'
import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { MODELS, parseClaudeAgentModelId } from '../../shared/config'
import type { ModelInfo } from '../../shared/types'
import { useModels, useRefreshModels } from '../lib/api'
import { byComputer } from '../lib/platform'
import { cx } from '../lib/cx'
import { bareModelName, modelProviders, pickerSections, providerKindOf, remembered, whyNot } from '../lib/modelGroups'
import { usePhone } from '../lib/phoneLayout'
import { ChatGptUnread } from './ChatGptModels'
import { ProviderMark } from './ProviderMark'
import { Popover } from './ui'

const FALLBACK_MODELS: ModelInfo[] = MODELS.map((model) => ({
  ...model,
  available: true,
  images: true,
  multiplier: 1,
  efforts: [],
}))

const FAVOURITES_KEY = 'favourite-models'
const RECENT_KEY = 'recent-models'
function readIds(key: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

const sign = 'shrink-0 rounded-[5px] px-1 text-[10.5px] font-medium'
const tokens = (count: number) => (count >= 1_000_000 ? `${Math.round(count / 100_000) / 10}M` : `${Math.round(count / 1000)}k`)

/** What sets a model apart, in a line. */
export function aboutModel(model: ModelInfo): string {
  if (!model.available) return model.notReady ? whyNot(model).sign : 'Needs an API key'
  const facts = [
    ...(model.description && model.description !== model.provider ? [model.description] : []),
    ...(model.context ? [`${tokens(model.context)} context`] : []),
    ...(model.price ? [`$${model.price.input} in, $${model.price.output} out${model.price.dearerAbove ? `, more above ${tokens(model.price.dearerAbove)}` : ''}`] : []),
  ]
  return facts.slice(0, 2).join(' · ') || (model.provider ?? 'Built-in')
}

const optionId = (list: string, section: string, model: string) => `${list}-${section}-${model}`

/** One model. The list can be hundreds long, so a row draws again only when it changed. */
const ModelRow = memo(function ModelRow({
  id,
  model,
  place,
  chosen,
  active,
  favourite,
  onPick,
  onFavourite,
}: {
  id: string
  model: ModelInfo
  /** Its provider, where the heading does not say. */
  place?: string
  chosen: boolean
  active: boolean
  favourite: boolean
  onPick: (id: string) => void
  onFavourite: (id: string) => void
}) {
  return (
    <li role="presentation" className={cx('group/row relative rounded-tile transition-colors hover:bg-surface-2 [contain-intrinsic-size:auto_46px] [content-visibility:auto]', active && 'bg-surface-2')}>
      <button
        id={id}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={chosen}
        disabled={!model.available}
        title={model.available ? undefined : (model.notReady ?? 'Add an API key in Settings → AI providers')}
        onClick={() => onPick(model.id)}
        className="flex w-full items-center gap-2 py-1.5 pl-2.5 pr-9 text-left disabled:cursor-not-allowed max-md:min-h-[52px] max-md:pr-12"
      >
        <span className={cx('min-w-0 flex-1', !model.available && 'opacity-45')}>
          <span className="flex items-baseline gap-1.5">
            <span className="min-w-0 truncate text-[13px] font-medium max-md:text-[15px]">{model.name}</span>
            {model.free && <span className={cx(sign, 'bg-success-soft text-success')}>Free</span>}
            {model.isNew && <span className={cx(sign, 'bg-accent-soft text-accent')}>New</span>}
            {model.multiplier > 1 && (
              <span className={cx(sign, 'bg-warning-soft text-warning')} title={`This model costs ×${model.multiplier} during its busy hours (UTC).`}>
                ×{model.multiplier}
              </span>
            )}
          </span>
          <span className="block truncate text-[11.5px] text-faint max-md:text-[12.5px]">{[...(place ? [place] : []), aboutModel(model)].join(' · ')}</span>
        </span>
        {chosen && <Check className="size-4 shrink-0 text-fg" />}
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={favourite ? `Remove ${model.name} from favourites` : `Add ${model.name} to favourites`}
        aria-pressed={favourite}
        onClick={() => onFavourite(model.id)}
        className={cx(
          'absolute inset-y-0 right-0 grid w-9 place-items-center text-faint transition-opacity hover:text-fg max-md:w-12',
          !favourite && 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 max-md:opacity-60',
        )}
      >
        <Star className={cx('size-3.5 max-md:size-4', favourite && 'fill-current text-fg')} />
      </button>
    </li>
  )
})

/** A quiet pill naming the model; opens a list of every model, with a search, grouped by provider. */
export function ModelPicker({
  value,
  onChange,
  disabled,
  up,
  noAgent,
  align = 'start',
  open: openProp,
  onOpenChange,
}: {
  value: string
  onChange: (id: string) => void
  disabled?: boolean
  /** Opens above the trigger, for a picker that sits at the bottom of the window. */
  up?: boolean
  /** Leaves Claude Agent out, for work that it does not do. */
  noAgent?: boolean
  align?: 'start' | 'end'
  /** Controlled open state, so a slash command can open the list. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const { data } = useModels()
  const [ownOpen, setOwnOpen] = useState(false)
  const open = openProp ?? ownOpen
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOwnOpen(next)
    onOpenChange?.(next)
  }
  const ref = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()
  const phone = usePhone()
  const [query, setQuery] = useState('')
  const wanted = useDeferredValue(query)
  const [favourites, setFavourites] = useState(() => readIds(FAVOURITES_KEY))
  const [recent, setRecent] = useState(() => readIds(RECENT_KEY))
  const [active, setActive] = useState(-1)
  const refresh = useRefreshModels()
  const listed = data?.items ?? FALLBACK_MODELS
  const models = useMemo(() => (noAgent ? listed.filter((model) => !parseClaudeAgentModelId(model.id)) : listed), [listed, noAgent])
  const providers = useMemo(() => modelProviders(models), [models])
  const placeOf = (model: ModelInfo) => providers.find((group) => group.id === providerKindOf(model).id)?.name
  const sections = useMemo(() => (open ? pickerSections(models, { query: wanted, favourites, recent }) : []), [open, models, wanted, favourites, recent])
  const rows = useMemo(() => sections.flatMap((section) => section.models.filter((model) => model.available).map((model) => ({ id: optionId(listId, section.id, model.id), model: model.id }))), [sections, listId])
  const current = models.find((model) => model.id === value) ?? (bareModelName(value) ? undefined : models[0])

  const refreshMutate = refresh.mutate
  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(-1)
    setFavourites(readIds(FAVOURITES_KEY))
    setRecent(readIds(RECENT_KEY))
    // Only lists older than a day are really asked for.
    refreshMutate(false)
  }, [open, refreshMutate])

  const pick = useRef((_: string) => {})
  pick.current = (id) => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(remembered(readIds(RECENT_KEY), id)))
    onChange(id)
    setOpen(false)
  }
  const onPick = useCallback((id: string) => pick.current(id), [])
  const onFavourite = useCallback((id: string) => {
    const before = readIds(FAVOURITES_KEY)
    const next = before.includes(id) ? before.filter((entry) => entry !== id) : [...before, id]
    localStorage.setItem(FAVOURITES_KEY, JSON.stringify(next))
    setFavourites(next)
  }, [])

  const onSearchKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      const row = rows[active] ?? (query.trim() ? rows[0] : undefined)
      if (row) onPick(row.model)
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step || !rows.length) return
    event.preventDefault()
    const next = active < 0 && step < 0 ? rows.length - 1 : (active + step + rows.length) % rows.length
    setActive(next)
    document.getElementById(rows[next].id)?.scrollIntoView({ block: 'nearest' })
  }

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => !ref.current?.contains(event.target as Node) && setOpen(false)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const triggerProvider = current ? placeOf(current) : null

  return (
    <div ref={ref} className="relative min-w-0 max-w-[180px]">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={current ? `${current.name}${triggerProvider ? ` · ${triggerProvider}` : ''}` : value}
        onClick={() => setOpen(!open)}
        className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-tile px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
      >
        <span className="min-w-0 truncate">{current?.name ?? bareModelName(value) ?? value}</span>
        <ChevronDown className="size-3.5 shrink-0 text-faint" />
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        role="dialog"
        aria-label="Choose a model"
        className={cx(
          'absolute z-40 w-[340px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[14px] bg-surface p-1 shadow-pop',
          up ? 'bottom-full mb-[3.25rem]' : 'top-full mt-1',
          align === 'end' ? 'right-0' : 'left-0',
        )}
      >
        <div className="flex items-center gap-2 border-b border-line px-2.5 pb-1.5 pt-1">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            type="text"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={rows[active]?.id}
            aria-label="Search models"
            placeholder={`Search ${models.length} models`}
            value={query}
            // By touch the keyboard would cover the list.
            autoFocus={!phone}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(-1)
              list.current?.scrollTo({ top: 0 })
            }}
            onKeyDown={onSearchKey}
            className="h-7 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint max-md:h-11 max-md:text-[16px]"
          />
          <button
            type="button"
            aria-label="Refresh the lists"
            title="Ask every provider for its models again"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate(true)}
            className="grid size-7 shrink-0 place-items-center rounded-tile text-faint transition-colors hover:bg-surface-2 hover:text-fg max-md:size-11"
          >
            <RefreshCw className={cx('size-3.5 max-md:size-4', refresh.isPending && refresh.variables && 'animate-spin')} />
          </button>
        </div>
        <ul ref={list} id={listId} role="listbox" aria-label="Models" className="scrollbar-thin max-h-[min(60vh,26rem)] overflow-y-auto overscroll-contain max-md:max-h-none max-md:min-h-0">
          {sections.map((section) => (
            <li key={section.id} role="presentation">
              <div className="flex items-center gap-2 px-2.5 pb-1 pt-2.5">
                {section.kind && <ProviderMark kind={section.kind} />}
                <span className="min-w-0 truncate text-[11px] font-medium uppercase tracking-[0.05em] text-faint">{section.name}</span>
                {section.kind && <span className="ml-auto text-[11px] tabular-nums text-faint">{section.models.length}</span>}
              </div>
              <ul role="group" aria-label={section.name}>
                {section.models.map((model) => {
                  const id = optionId(listId, section.id, model.id)
                  return (
                    <ModelRow
                      key={model.id}
                      id={id}
                      model={model}
                      place={section.kind ? undefined : placeOf(model)}
                      chosen={model.id === value}
                      active={rows[active]?.id === id}
                      favourite={favourites.includes(model.id)}
                      onPick={onPick}
                      onFavourite={onFavourite}
                    />
                  )
                })}
              </ul>
            </li>
          ))}
        </ul>
        {(data?.chatgpt === 'unread' || data?.chatgpt === 'reading') && !wanted.trim() && <ChatGptUnread list={data.chatgpt} className="mx-1.5 my-1.5" />}
        {!sections.length && <p className="px-2.5 py-4 text-[12px] text-faint">{wanted.trim() ? `No model matches “${wanted.trim()}”. Try a shorter word.` : 'No providers yet. Add one in Settings → AI providers.'}</p>}
        <div className="mt-1 flex items-center justify-between border-t border-line px-2.5 py-2">
          <Link to="/models" onClick={() => setOpen(false)} className="text-[11.5px] font-medium text-muted underline-offset-2 max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:text-[13px] hover:text-fg hover:underline">
            All models
          </Link>
          {!byComputer() && <Link to="/settings?tab=providers" onClick={() => setOpen(false)} className="text-[11.5px] font-medium text-muted underline-offset-2 max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:text-[13px] hover:text-fg hover:underline">
            Manage providers
          </Link>}
        </div>
      </Popover>
    </div>
  )
}
