import { ArrowDown, ArrowUp, CheckCircle2, ExternalLink, KeyRound, Plus, Search, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../lib/api'
import { cx } from '../lib/cx'
import { desktop, type SearchApiEntry, type SearchApiInput, type SearchApiList, type SearchApiTest, type SearchProviderId } from '../lib/desktop'
import { inPhone, noComputer } from '../lib/transport'
import { SettingsIntro } from './SettingsIntro'
import { Badge, Button, Input, Spinner, useToast } from './ui'

type ProviderInfo = {
  id: SearchProviderId
  name: string
  limit: string
  keyPlaceholder: string
  helpUrl: string
  helpLabel: string
  note?: string
}

const PROVIDERS: ProviderInfo[] = [
  {
    id: 'google',
    name: 'Google Custom Search',
    limit: 'Existing keys only',
    keyPlaceholder: 'Google API key (AIza…)',
    helpUrl: 'https://console.cloud.google.com/apis/credentials',
    helpLabel: 'Google Cloud credentials',
    note: 'Google closed this API to new customers and ends it on 1 January 2027. A saved key still works until then; keep Brave or Exa below it as fallback.',
  },
  {
    id: 'brave',
    name: 'Brave Search',
    limit: '$5 free credit / month',
    keyPlaceholder: 'Brave subscription token',
    helpUrl: 'https://api-dashboard.search.brave.com/register',
    helpLabel: 'Brave API dashboard',
    note: 'About 1,000 searches from the monthly credit. Brave requires a card at signup even when the prepaid amount is $0.',
  },
  {
    id: 'exa',
    name: 'Exa',
    limit: '$10 free credits / month',
    keyPlaceholder: 'Exa API key',
    helpUrl: 'https://dashboard.exa.ai/api-keys',
    helpLabel: 'Exa API keys',
    note: 'About 1,500 searches a month at auto, no card required. Deep research is opt-in and costs more, so use it only for hard questions. Exa searches semantically, so natural-language queries work better than keywords.',
  },
]

const providerOf = (id: SearchProviderId) => PROVIDERS.find((provider) => provider.id === id) ?? PROVIDERS[0]

type DraftEntry = SearchApiEntry & { key: string }

type Draft = { provider: SearchProviderId; label: string; key: string; cx: string }

const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `api_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`

const emptyDraft: Draft = { provider: 'brave', label: '', key: '', cx: '' }

/** Without a computer the agent itself keeps them, and answers over the same way as everything else. */
const ofAgent: NonNullable<NonNullable<ReturnType<typeof desktop>>['searchApis']> = {
  list: () => api<SearchApiList>('/search-apis'),
  save: (entries) => api<SearchApiList>('/search-apis', { method: 'PUT', json: { entries } }),
  test: (id) => api<SearchApiTest>(`/search-apis/${id}/test`, { method: 'POST' }),
}

/** Paid search APIs: the order here is the order `web_search` tries them in. */
export function SearchSettings() {
  const alone = noComputer()
  const bridge = desktop()?.searchApis ?? (alone ? ofAgent : undefined)
  const toast = useToast()
  const [entries, setEntries] = useState<DraftEntry[]>([])
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [loading, setLoading] = useState(Boolean(bridge))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [tests, setTests] = useState<Record<string, SearchApiTest | 'loading'>>({})
  const [max, setMax] = useState(12)

  const load = async () => {
    if (!bridge) return
    setLoading(true)
    setError('')
    try {
      const list = await bridge.list()
      setEntries(list.entries.map((entry) => ({ ...entry, key: '' })))
      setMax(list.max)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read the search APIs.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // The bridge is stable for the life of the window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!bridge) {
    return (
      <section>
        <SettingsIntro
          Icon={Search}
          title="Search APIs"
          description="Paid search APIs are configured in the desktop app, because the keys are kept on this computer and used by the local search tool."
        />
      </section>
    )
  }

  const add = () => {
    const key = draft.key.trim()
    const cx = draft.cx.trim()
    if (key.length < 8) {
      toast('Paste a valid API key first', 'danger')
      return
    }
    if (draft.provider === 'google' && !cx) {
      toast('Google also needs the Search Engine ID (cx)', 'danger')
      return
    }
    setEntries((current) => [
      ...current,
      {
        id: newId(),
        provider: draft.provider,
        label: draft.label.trim(),
        cx: draft.provider === 'google' ? cx : '',
        enabled: true,
        hasKey: false,
        keyHint: '',
        key,
      },
    ])
    setDraft(emptyDraft)
  }

  const save = async () => {
    setSaving(true)
    try {
      const payload: SearchApiInput[] = entries.map(({ id, provider, label, cx, enabled, key }) => ({
        id,
        provider,
        label,
        cx,
        enabled,
        ...(key ? { key } : {}),
      }))
      const saved = await bridge.save(payload)
      setEntries(saved.entries.map((entry) => ({ ...entry, key: '' })))
      setMax(saved.max)
      setTests({})
      toast('Search APIs saved')
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Could not save the search APIs', 'danger')
    } finally {
      setSaving(false)
    }
  }

  const move = (index: number, step: number) => {
    setEntries((current) => {
      const next = [...current]
      const target = index + step
      if (target < 0 || target >= next.length) return current
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const runTest = async (entry: DraftEntry) => {
    setTests((current) => ({ ...current, [entry.id]: 'loading' }))
    try {
      const result = await bridge.test(entry.id)
      setTests((current) => ({ ...current, [entry.id]: result }))
    } catch (reason) {
      setTests((current) => ({
        ...current,
        [entry.id]: {
          ok: false,
          provider: entry.provider,
          name: providerOf(entry.provider).name,
          ms: 0,
          error: reason instanceof Error ? reason.message : 'The test failed.',
        },
      }))
    }
  }

  const provider = providerOf(draft.provider)

  return (
    <section>
      <SettingsIntro
        Icon={Search}
        title="Search APIs"
        description={
          <>
            <code className="rounded bg-surface-2 px-1 py-0.5 text-[12px]">web_search</code> tries these in order. If a key fails or returns nothing,
            the next one runs. {alone ? (inPhone() ? 'Without one, or when every API fails, Exa’s free search is used: it needs no key and allows a limited number of searches.' : 'Without one, or when every API fails, the service searches, with a daily limit.') : 'When every API fails, Sir Code’s built-in Google search is used.'} What is searched for goes to the provider that answers. The best pages are then opened and
            turned into concrete evidence with sources for the assistant to answer from.
          </>
        }
        action={
          <Button variant="primary" onClick={() => void save()} loading={saving} disabled={loading || Boolean(error)}>
            Save
          </Button>
        }
      />

      <div className="mt-3 flex items-start gap-2.5 rounded-card bg-surface-2/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-muted">
        <KeyRound className="mt-0.5 size-4 shrink-0 text-faint" />
        <p>
          {alone ? (inPhone() ? 'Keys are kept encrypted on this phone.' : 'Keys are kept encrypted by Sir Code’s service.') : "Keys are kept in the system's key manager, or in the desktop app's data folder on a computer without one."} The page never
          reads them back, and a test uses the saved key without showing it. Each provider can have several keys.
        </p>
      </div>

      {error ? (
        <div className="mt-4 rounded-card border border-danger/30 bg-danger-soft p-4">
          <p className="text-[13px] text-danger">{error}</p>
          <Button className="mt-3" size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div className="mt-4 flex items-center gap-2 text-[13px] text-faint">
          <Spinner className="size-4" />
          Reading the saved APIs…
        </div>
      ) : (
        <>
          <div className="mt-4 flex items-center justify-between gap-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-faint">Priority</h3>
            <span className="text-[11.5px] text-faint">
              {entries.length} of {max}
            </span>
          </div>

          {entries.length ? (
            <ol className="mt-2 space-y-2.5">
              {entries.map((entry, index) => {
                const info = providerOf(entry.provider)
                const test = tests[entry.id]
                const dirtyKey = Boolean(entry.key.trim())
                return (
                  <li key={entry.id} className={cx('rounded-card bg-surface p-4 shadow-card', !entry.enabled && 'opacity-70')}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-surface-2 text-[11.5px] font-semibold text-muted">
                        {index + 1}
                      </span>
                      <Badge>{info.name}</Badge>
                      <Input
                        value={entry.label}
                        onChange={(event) =>
                          setEntries((current) => current.map((item) => (item.id === entry.id ? { ...item, label: event.target.value } : item)))
                        }
                        placeholder={`Name, e.g. ${info.name} key 1`}
                        aria-label={`Name for ${info.name} API ${index + 1}`}
                        maxLength={60}
                        className="h-8 min-w-32 max-w-[240px] flex-1 text-[12.5px]"
                      />
                      <div className="ml-auto flex items-center gap-1 max-sm:w-full max-sm:justify-end">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={entry.enabled}
                          aria-label={`Use ${info.name} API ${index + 1}`}
                          onClick={() =>
                            setEntries((current) => current.map((item) => (item.id === entry.id ? { ...item, enabled: !item.enabled } : item)))
                          }
                          className={cx(
                            'relative h-5 w-9 shrink-0 rounded-full transition-colors',
                            entry.enabled ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong',
                          )}
                        >
                          <span
                            className={cx(
                              'absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]',
                              entry.enabled ? 'left-[18px]' : 'left-0.5',
                            )}
                          />
                        </button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => move(index, -1)}
                          disabled={index === 0}
                          aria-label={`Move ${info.name} up`}
                        >
                          <ArrowUp />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => move(index, 1)}
                          disabled={index === entries.length - 1}
                          aria-label={`Move ${info.name} down`}
                        >
                          <ArrowDown />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => setEntries((current) => current.filter((item) => item.id !== entry.id))}
                          aria-label={`Remove ${info.name} API ${index + 1}`}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </div>

                    <div className={cx('mt-3 grid gap-2.5', entry.provider === 'google' && 'sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]')}>
                      <label className="block min-w-0">
                        <span className="mb-1 block text-[11.5px] font-medium text-muted">API key</span>
                        <Input
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          value={entry.key}
                          onChange={(event) =>
                            setEntries((current) => current.map((item) => (item.id === entry.id ? { ...item, key: event.target.value } : item)))
                          }
                          placeholder={entry.hasKey ? `Saved key ••••${entry.keyHint} — leave blank to keep` : info.keyPlaceholder}
                          aria-label={`API key for ${info.name} API ${index + 1}`}
                          className="h-8 text-[12.5px]"
                        />
                      </label>
                      {entry.provider === 'google' ? (
                        <label className="block min-w-0">
                          <span className="mb-1 block text-[11.5px] font-medium text-muted">Search Engine ID (cx)</span>
                          <Input
                            value={entry.cx}
                            onChange={(event) =>
                              setEntries((current) => current.map((item) => (item.id === entry.id ? { ...item, cx: event.target.value } : item)))
                            }
                            placeholder="Programmable Search Engine ID"
                            aria-label={`Search Engine ID for Google API ${index + 1}`}
                            className="h-8 text-[12.5px]"
                          />
                        </label>
                      ) : null}
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void runTest(entry)}
                        loading={test === 'loading'}
                        disabled={!entry.hasKey || dirtyKey}
                        title={!entry.hasKey ? 'Save this key before testing it.' : dirtyKey ? 'Save the new key before testing it.' : undefined}
                      >
                        Test
                      </Button>
                      {dirtyKey || !entry.hasKey ? (
                        <span className="text-[11.5px] text-faint">Save to test this key.</span>
                      ) : test && test !== 'loading' ? (
                        test.ok ? (
                          <span className="flex items-center gap-1.5 text-[11.5px] text-success">
                            <CheckCircle2 className="size-3.5" />
                            {test.count} result{test.count === 1 ? '' : 's'} · {test.ms} ms
                          </span>
                        ) : (
                          <span className="max-w-full break-words text-[11.5px] text-danger">{test.error}</span>
                        )
                      ) : (
                        <span className="text-[11.5px] text-faint">One small test query (“OpenAI”).</span>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          ) : (
            <p className="mt-2 rounded-card border border-line-strong border-dashed px-4 py-5 text-[12.5px] leading-relaxed text-faint">
              No paid API connected. <code className="text-[12px]">web_search</code> uses the built-in search. Add one below to
              start with a faster, more reliable source.
            </p>
          )}

          <div className="mt-5 rounded-card border border-line bg-surface-2/40 p-4">
            <h3 className="flex items-center gap-2 text-[13px] font-semibold">
              <Plus className="size-4 text-faint" />
              Add an API
            </h3>
            <div role="radiogroup" aria-label="Search API provider" className="mt-3 grid gap-2 sm:grid-cols-3">
              {PROVIDERS.map((item) => {
                const selected = draft.provider === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setDraft((current) => ({ ...current, provider: item.id, cx: item.id === 'google' ? current.cx : '' }))}
                    className={cx(
                      'rounded-tile border px-3 py-2.5 text-left transition-colors',
                      selected ? 'border-fg bg-surface shadow-sm' : 'border-line bg-surface/60 hover:bg-surface',
                    )}
                  >
                    <span className="block text-[12.5px] font-medium">{item.name}</span>
                    <span className="mt-0.5 block text-[11.5px] text-faint">{item.limit}</span>
                  </button>
                )
              })}
            </div>

            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] leading-relaxed text-faint">
              {provider.note}
              <a
                href={provider.helpUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-muted underline decoration-line-strong underline-offset-2 hover:text-fg"
              >
                {provider.helpLabel}
                <ExternalLink className="size-3" />
              </a>
            </p>

            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="mb-1 block text-[11.5px] font-medium text-muted">Name (optional)</span>
                <Input
                  value={draft.label}
                  onChange={(event) => setDraft((current) => ({ ...current, label: event.target.value }))}
                  placeholder="e.g. main key"
                  maxLength={60}
                  className="h-8 text-[12.5px]"
                />
              </label>
              <label className="block min-w-0">
                <span className="mb-1 block text-[11.5px] font-medium text-muted">API key</span>
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.key}
                  onChange={(event) => setDraft((current) => ({ ...current, key: event.target.value }))}
                  placeholder={provider.keyPlaceholder}
                  className="h-8 text-[12.5px]"
                />
              </label>
              {draft.provider === 'google' ? (
                <label className="block min-w-0 sm:col-span-2">
                  <span className="mb-1 block text-[11.5px] font-medium text-muted">Search Engine ID (cx)</span>
                  <Input
                    value={draft.cx}
                    onChange={(event) => setDraft((current) => ({ ...current, cx: event.target.value }))}
                    placeholder="Programmable Search Engine ID"
                    className="h-8 text-[12.5px]"
                  />
                </label>
              ) : null}
            </div>

            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="flex items-center gap-1.5 text-[11.5px] text-faint">
                <Search className="size-3.5" />
                The new API goes to the bottom; move it up to try it first.
              </p>
              <Button size="sm" onClick={add} disabled={loading || entries.length >= max} title={entries.length >= max ? `You can add up to ${max} APIs.` : undefined}>
                <Plus />
                Add
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
