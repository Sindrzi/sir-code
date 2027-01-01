import { AudioLines, Bell, Brain, Check, ChevronRight, CircleUser, Database, Download, Folder, Gauge, Globe, Keyboard, KeyRound, Laptop, Link2, MapPin, Monitor, Moon, Plus, RefreshCw, Search, Server, ShieldCheck, SlidersHorizontal, Smartphone, Sparkles, Sun, Trash2, UserRound, Users } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import {
  COMPACT_STOPS,
  DEFAULT_COMPACT_TOKENS,
  DEFAULT_MODEL,
  DEFAULT_SUBAGENT_DEPTH,
  DEFAULT_SUBAGENT_LIMIT,
  MAX_INSTRUCTIONS_CHARS,
  MAX_SUBAGENT_DEPTH,
  MIN_SUBAGENT_DEPTH,
  SUBAGENT_LIMIT_STOPS,
  compactLabel,
  subagentLimitLabel,
} from '../../shared/config'
import type { ApprovalMode } from '../../shared/config'
import { AlwaysOnTools } from '../components/AlwaysOnTools'
import { useApprovalOptions } from '../components/ApprovalPicker'
import { BackgroundSettings } from '../components/BackgroundSettings'
import { ShotShortcut } from '../components/ShotShortcut'
import { UninstallSettings } from '../components/UninstallSettings'
import { MemorySettings } from '../components/MemorySettings'
import { ModelPicker } from '../components/ModelPicker'
import { NotificationSettings } from '../components/NotificationSettings'
import { AccountSettings } from '../components/AccountSettings'
import { PhoneSettings } from '../components/PhoneSettings'
import { SyncSettings } from '../components/SyncSettings'
import { useProjectDialogs } from '../components/ProjectDialogs'
import { ProfileSettings } from '../components/ProfileSettings'
import { ProvidersSettings } from '../components/ProvidersSettings'
import { SearchSettings } from '../components/SearchSettings'
import { PermissionRules } from '../components/PermissionRules'
import { SecretsView } from '../components/SecretsView'
import { inPhone, noComputer } from '../lib/transport'
import { PlaceSettings } from '../remote/PlaceSettings'
import { SettingsIntro } from '../components/SettingsIntro'
import { UpdateSettings } from '../components/UpdateParts'
import { VoiceSettings } from '../components/VoiceSettings'
import { Badge, Button, ConfirmDialog, Spinner, useToast } from '../components/ui'
import { Switch } from '../components/McpView'
import { useConversations, useDeleteAllConversations, useMe, useModels, useProjects, useSaveSettings, useSettings } from '../lib/api'
import { readApprovalMode, writeApprovalMode } from '../lib/approvals'
import { byComputer, isPhone, mayUseMode } from '../lib/platform'
import { SHORTCUT_GROUPS, SHOT_LABEL } from '../../shared/shortcuts'
import { projectsByActivity } from '../lib/projects'
import { cx } from '../lib/cx'
import { desktop } from '../lib/desktop'
import { untilLabel } from '../lib/format'
import { useSync } from '../lib/sync'
import { readTheme, writeTheme, type Theme } from '../lib/theme'
import { readWebSettings, subscribeWebSettings, writeWebSettings, type WebSettings } from '../lib/webSettings'

/** One tab per kind of setting, so nothing is buried under everything else. */
const THEMES: { id: Theme; label: string; description: string; Icon: typeof Sun }[] = [
  { id: 'light', label: 'Light', description: 'Warm paper and soft shadows.', Icon: Sun },
  { id: 'dark', label: 'Dark', description: 'Warm graphite, easier at night.', Icon: Moon },
  { id: 'system', label: 'System', description: 'Follow the setting of this device.', Icon: Monitor },
]

export const SETTINGS_SECTIONS = [
  { id: 'computer', label: 'Where it works', Icon: Laptop },
  { id: 'profile', label: 'Profile', Icon: UserRound },
  { id: 'account', label: 'Account', Icon: CircleUser },
  { id: 'sync', label: 'Sync', Icon: RefreshCw },
  { id: 'personalization', label: 'Personalization', Icon: Sparkles },
  { id: 'security', label: 'Security', Icon: ShieldCheck },
  { id: 'secrets', label: 'Secrets', Icon: KeyRound },
  { id: 'notifications', label: 'Notifications', Icon: Bell },
  { id: 'phone', label: 'Phone', Icon: Smartphone },
  { id: 'memory', label: 'Memory', Icon: Brain },
  { id: 'browser', label: 'Browser', Icon: Globe },
  { id: 'search', label: 'Search', Icon: Search },
  { id: 'providers', label: 'AI providers', Icon: Server },
  { id: 'voice', label: 'Voice', Icon: AudioLines },
  { id: 'shortcuts', label: 'Shortcuts', Icon: Keyboard },
  { id: 'general', label: 'General', Icon: SlidersHorizontal },
  { id: 'updates', label: 'Updates', Icon: Download },
  { id: 'data', label: 'Data', Icon: Database },
] as const

/** The pages that work here. A phone that shows a computer has only what the computer lets
 * it change, and one without a computer what there is without it; only the desktop app can connect a phone or keep chats in another place. */
const ON_PHONE = ['computer', 'profile', 'security', 'secrets', 'memory', 'voice', 'general']
const ALONE = ['computer', 'profile', 'account', 'personalization', 'security', 'memory', 'search', 'providers', 'voice', 'general', 'data']
export const settingsPages = () => SETTINGS_SECTIONS.filter(({ id }) => (isPhone() ? (byComputer() ? ON_PHONE : ALONE).includes(id) : id !== 'computer' && (id !== 'phone' || desktop()?.phone) && ((id !== 'account' && id !== 'sync') || desktop()?.sync) && (id !== 'updates' || desktop()?.updates)))

type TabId = (typeof SETTINGS_SECTIONS)[number]['id']

export function Settings() {
  const { data: me } = useMe()
  const toast = useToast()
  const navigate = useNavigate()
  const [confirm, setConfirm] = useState(false)
  const sync = useSync()
  const synced = Boolean(sync?.place || (isPhone() && !inPhone() && sync?.account))
  const [params, setParams] = useSearchParams()
  // The open tab lives in the URL, so a refresh or the back button lands on the
  // same page and a link to Settings can point at one section.
  const requested = params.get('tab')
  const pages = settingsPages()
  const tab: TabId = pages.some((item) => item.id === requested) ? (requested as TabId) : pages[0].id
  const scrollRef = useRef<HTMLDivElement>(null)
  const tabButtons = useRef<Record<string, HTMLButtonElement | null>>({})
  const selectTab = (next: TabId) => {
    const search = new URLSearchParams(params)
    if (next === pages[0].id) search.delete('tab')
    else search.set('tab', next)
    setParams(search, { replace: true })
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const onTabKey = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0
    if (!step && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const next =
      event.key === 'Home' ? 0 : event.key === 'End' ? pages.length - 1 : (index + step + pages.length) % pages.length
    const id = pages[next].id
    selectTab(id)
    tabButtons.current[id]?.focus()
  }
  // On a narrow screen the tabs scroll sideways, so the open tab can sit off
  // screen when Settings is opened from a link. Keep it in view.
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 767px)')
    let live = true
    const ensure = () => {
      if (!live || !narrow.matches) return
      const node = tabButtons.current[tab]
      const strip = node?.parentElement
      if (!node || !strip) return
      const box = strip.getBoundingClientRect()
      const item = node.getBoundingClientRect()
      const delta = item.left < box.left ? item.left - box.left - 8 : item.right > box.right ? item.right - box.right + 8 : 0
      if (delta) strip.scrollLeft += delta
    }
    // The first layout can happen before the web font has widened the labels,
    // so check again after a frame and once fonts are ready. Resizing a window
    // while this tab is open can also push it out of the strip.
    const frame = window.requestAnimationFrame(ensure)
    void document.fonts?.ready.then(ensure)
    narrow.addEventListener('change', ensure)
    window.addEventListener('resize', ensure)
    // A layout change can also come without a window resize (for example a
    // devtools viewport switch), so follow the strip's own size too.
    const strip = tabButtons.current[tab]?.parentElement
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(ensure)
    if (strip) observer?.observe(strip)
    return () => {
      live = false
      window.cancelAnimationFrame(frame)
      narrow.removeEventListener('change', ensure)
      window.removeEventListener('resize', ensure)
      observer?.disconnect()
    }
  }, [tab])
  const approvalOptions = useApprovalOptions()
  const [approvals, setApprovals] = useState<ApprovalMode>(readApprovalMode)
  const [theme, setTheme] = useState<Theme>(readTheme)
  const changeTheme = (next: Theme) => {
    setTheme(next)
    writeTheme(next)
  }
  const changeApprovals = async (next: ApprovalMode) => {
    if (!(await mayUseMode(next))) return
    setApprovals(next)
    writeApprovalMode(next)
  }
  const clear = useDeleteAllConversations()
  const { data: settings } = useSettings()
  const saveSettings = useSaveSettings()
  // What is being typed; null until the person types, so the saved text shows.
  const [draft, setDraft] = useState<string | null>(null)
  // Sent once and not again until the text changes, so a failure does not repeat itself.
  const sent = useRef<string | null>(null)
  // The last text the server took. It trims, so what it keeps may differ from what was typed.
  const [taken, setTaken] = useState<string | null>(null)
  const saved = settings?.instructions ?? ''
  const instructions = draft ?? saved
  const limit = settings?.limit ?? MAX_INSTRUCTIONS_CHARS
  const overLimit = instructions.length > limit
  const unsaved = Boolean(settings) && draft !== null && draft !== saved && draft !== taken
  const saveInstructions = () => {
    if (!unsaved || overLimit || saveSettings.isPending || sent.current === draft) return
    sent.current = draft
    saveSettings.mutate({ instructions }, { onSuccess: () => setTaken(instructions), onError: (error) => toast(error instanceof Error ? error.message : 'Could not save instructions', 'danger') })
  }
  const latest = useRef(saveInstructions)
  latest.current = saveInstructions
  useEffect(() => {
    if (!unsaved) return
    const timer = window.setTimeout(() => latest.current(), 800)
    return () => window.clearTimeout(timer)
  }, [draft, unsaved, saveSettings.isPending])
  // Leaving the page before the pause is over still saves.
  useEffect(() => () => latest.current(), [])
  const [compact, setCompact] = useState(DEFAULT_COMPACT_TOKENS)
  const [subagents, setSubagents] = useState(DEFAULT_SUBAGENT_DEPTH)
  const [subagentLimit, setSubagentLimit] = useState<number>(DEFAULT_SUBAGENT_LIMIT)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!settings || loaded) return
    setCompact(settings.compactTokens ?? DEFAULT_COMPACT_TOKENS)
    setSubagents(settings.subagentDepth ?? DEFAULT_SUBAGENT_DEPTH)
    setSubagentLimit(settings.subagentLimit ?? DEFAULT_SUBAGENT_LIMIT)
    setLoaded(true)
  }, [settings, loaded])
  const changeSubagentDepth = (next: number) => {
    setSubagents(next)
    saveSettings.mutate(
      { subagentDepth: next },
      {
        onSuccess: () => toast('Subagent nesting saved'),
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the subagent depth', 'danger'),
      },
    )
  }
  const usable = useModels().data?.items.filter((model) => model.available)
  const firstModel = (usable?.find((model) => model.id === DEFAULT_MODEL) ?? usable?.[0])?.id ?? DEFAULT_MODEL
  const changeGoalModel = (next: string) =>
    saveSettings.mutate(
      { goalModel: next },
      {
        onSuccess: () => toast('Model for goals saved'),
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the model', 'danger'),
      },
    )
  const changeSubagentLimit = (next: number) => {
    setSubagentLimit(next)
    saveSettings.mutate(
      { subagentLimit: next },
      {
        onSuccess: () => toast('Subagent limit saved'),
        onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the subagent limit', 'danger'),
      },
    )
  }
  const compactAt = Math.max(0, COMPACT_STOPS.findLastIndex((stop) => stop <= compact))
  if (!me) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center">
        <Spinner className="size-6" />
      </div>
    )
  }
  const { used, limit: daily } = me.usage
  const usedPercent = daily === null ? 0 : Math.min(100, Math.round((used / daily) * 100))
  const connections: { label: string; ok: boolean; detail: string; action?: React.ReactNode }[] = [
    {
      label: 'Built-in API',
      ok: me.capabilities.ai,
      detail: me.capabilities.ai ? 'OPENAI_API_KEY is set' : 'No server key; connect a provider in AI providers',
    },
    { label: 'Database', ok: me.capabilities.database, detail: 'D1 via the DB binding' },
    { label: 'Access', ok: true, detail: 'No sign-in required' },
  ]
  return (
    <div ref={scrollRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[960px] px-5 py-8 max-md:pt-5 md:px-8 md:py-10">
        <header>
          <div className="min-w-0">
            <h1 className="text-[24px] font-semibold tracking-[-0.02em]">Settings</h1>
            <p className="mt-1 max-w-[560px] text-[13px] leading-relaxed text-muted max-md:hidden">
              How Sir Code answers, remembers and looks. Choices save as you make them unless the section says otherwise.
            </p>
          </div>
        </header>

        <div className="mt-6 max-md:mt-2 md:grid md:grid-cols-[212px_minmax(0,1fr)] md:gap-8">
          <div
            role="tablist"
            aria-label="Settings"
            className="phone-tabs scrollbar-thin -mx-1 flex gap-0.5 overflow-x-auto px-1 pb-1 md:sticky md:top-6 md:mx-0 md:flex-col md:self-start md:overflow-visible md:px-0 md:pb-0"
          >
            {pages.map(({ id, label, Icon }, index) => (
              <button
                key={id}
                ref={(node) => {
                  tabButtons.current[id] = node
                }}
                id={`settings-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={tab === id}
                aria-controls="settings-panel"
                tabIndex={tab === id ? 0 : -1}
                onClick={() => selectTab(id)}
                onKeyDown={(event) => onTabKey(event, index)}
                className={cx(
                  'group/tab relative flex shrink-0 items-center gap-2 rounded-tile px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors md:w-full',
                  tab === id ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-surface-2/60 hover:text-fg',
                )}
              >
                <Icon className={cx('size-4 shrink-0', tab === id ? 'text-fg' : 'text-faint group-hover/tab:text-muted')} />
                <span className="min-w-0 flex-1 truncate">{label}</span>
              </button>
            ))}
          </div>

          <div
            id="settings-panel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${tab}`}
            className="mt-6 flex min-w-0 flex-col gap-8 md:mt-0"
          >
        {tab === 'computer' && <PlaceSettings />}
        {tab === 'profile' && <ProfileSettings />}
        {tab === 'updates' && <UpdateSettings />}
        {tab === 'secrets' && <SecretsView />}
        {tab === 'general' && <BackgroundSettings />}

        <section className={cx(tab !== 'general' && 'hidden')}>
          <SettingsIntro
            Icon={Sun}
            title="Appearance"
            description="Warm paper by day, warm graphite at night. System follows your device while Sir Code is open."
          />
          <div role="radiogroup" aria-label="Theme" className="mt-3 grid gap-2 sm:grid-cols-3">
            {THEMES.map(({ id, label, description, Icon }) => {
              const selected = theme === id
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => changeTheme(id)}
                  className={cx(
                    'rounded-card border bg-surface p-3 text-left shadow-card transition-colors',
                    selected ? 'border-line-strong ring-1 ring-line-strong' : 'border-line hover:bg-surface-2',
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <span
                      className={cx(
                        'grid size-8 shrink-0 place-items-center rounded-[7px] border border-line/70',
                        id === 'light' && 'bg-[#f8f7f3] text-[#5b554b]',
                        id === 'dark' && 'bg-[#201e1a] text-[#d8d0c2]',
                        id === 'system' && 'bg-[linear-gradient(90deg,#f8f7f3_0_50%,#201e1a_50%_100%)] text-[#8a8175]',
                      )}
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <span className="text-[13px] font-medium">{label}</span>
                    {selected && <Check className="ml-auto size-4 shrink-0 text-fg" />}
                  </span>
                  <span className="mt-1.5 block text-[11.5px] leading-relaxed text-faint">{description}</span>
                </button>
              )
            })}
          </div>
        </section>

        <section className={cx(tab !== 'general' && 'hidden')}>
          <SettingsIntro Icon={Gauge} title="Usage" description={daily === null ? 'Sir Code sets no limit here. Your AI provider has its own limits and prices.' : 'Replies used today, and when the allowance starts again.'} />
          <div className="mt-3 rounded-card border border-line/70 bg-surface p-5 shadow-card">
            <div className="flex items-end justify-between gap-4">
              <div>
                <p className="text-[28px] font-semibold leading-none tracking-[-0.025em] tabular-nums">
                  {used}
                  {daily !== null && <span className="ml-1.5 text-[15px] font-normal tracking-normal text-faint">/ {daily}</span>}
                </p>
                <p className="mt-1.5 text-[12.5px] text-muted">replies today</p>
              </div>
              {daily !== null && <p className="pb-0.5 text-right text-[12px] text-faint">Resets {untilLabel(me.usage.resetsAt)}</p>}
            </div>
            {daily !== null && (
              <>
                <div className="mt-5 h-2 overflow-hidden rounded-full bg-surface-2">
                  <div className="h-full rounded-full bg-fg transition-[width] duration-500" style={{ width: `${usedPercent}%` }} />
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-3 text-[11.5px] tabular-nums text-faint">
                  <span>{usedPercent}% used</span>
                  <span>{Math.max(0, daily - used)} left today</span>
                </div>
              </>
            )}
          </div>
        </section>

        <section className={cx(tab !== 'personalization' && 'hidden')}>
          <SettingsIntro
            Icon={Sparkles}
            title="Instructions"
            description="Your own directions, added to the system prompt of every chat: language, tone, how much detail you want, which tools to prefer."
          />
          <div className="mt-3 rounded-card bg-surface p-4 shadow-card">
            <textarea
              value={instructions}
              onChange={(event) => {
                sent.current = null
                setTaken(null)
                setDraft(event.target.value)
              }}
              onBlur={saveInstructions}
              disabled={!loaded}
              rows={6}
              spellCheck={false}
              placeholder={'Answer in Polish. Keep replies short.\nPrefer TypeScript and the file tools over shell commands.'}
              aria-label="Instructions"
              className="scrollbar-thin block w-full resize-y rounded-control border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] leading-relaxed text-fg placeholder:text-faint transition-[border-color,box-shadow] focus:border-accent/60 focus:outline-none focus:ring-[3px] focus:ring-accent/15"
            />
            <div className="mt-2 flex items-center justify-between gap-3">
              <span className={overLimit ? 'text-[12px] tabular-nums text-danger' : 'text-[12px] tabular-nums text-faint'}>
                {instructions.length.toLocaleString()} / {limit.toLocaleString()}
              </span>
              <span role="status" className={cx('text-[12px]', saveSettings.isError || overLimit ? 'text-danger' : 'text-faint')}>
                {overLimit ? 'Too long to save' : saveSettings.isPending || (unsaved && !saveSettings.isError) ? 'Saving…' : unsaved ? 'Not saved; type to try again' : draft !== null ? 'Saved' : ''}
              </span>
            </div>
            <p className="mt-1 text-[11.5px] text-faint">Saves as you type. The change applies to every new reply.</p>
          </div>
        </section>

        <section className={cx(tab !== 'personalization' && 'hidden')}>
          <SettingsIntro
            Icon={SlidersHorizontal}
            title="Context"
            description="When a chat grows past this many tokens, its own model sums it up and goes on from the summary, also in the middle of long work. If the model has a smaller context window, Sir Code compacts before that is full. /compact does it now, and takes a note on what to keep. /autocompact 400k in a chat sets any size."
          />
          <div className="mt-3 rounded-card bg-surface p-4 shadow-card">
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-[13.5px] font-medium">Compact after</p>
              <p className="font-mono text-[13px] tabular-nums text-muted">{compactLabel(compact)} tokens</p>
            </div>
            <input
              type="range"
              min={0}
              max={COMPACT_STOPS.length - 1}
              step={1}
              value={compactAt}
              onChange={(event) => setCompact(COMPACT_STOPS[Number(event.target.value)])}
              aria-label="Compact after tokens"
              className="mt-3 block w-full accent-fg"
            />
            <div className="mt-1 flex justify-between text-[11px] tabular-nums text-faint">
              <span>8k</span>
              <span>1M</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[COMPACT_STOPS[0], DEFAULT_COMPACT_TOKENS, COMPACT_STOPS[COMPACT_STOPS.length - 1]].map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setCompact(value)}
                  aria-pressed={compact === value}
                  className={cx(
                    'rounded-[8px] border px-2 py-1 text-[11.5px] font-medium tabular-nums transition-colors',
                    compact === value ? 'border-line-strong bg-surface-2 text-fg' : 'border-line text-muted hover:text-fg',
                  )}
                >
                  {compactLabel(value)}
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-[11.5px] text-faint">Default is {compactLabel(DEFAULT_COMPACT_TOKENS)}.</span>
              <Button
                onClick={() =>
                  saveSettings.mutate(
                    { compactTokens: compact },
                    {
                      onSuccess: () => toast('Context size saved'),
                      onError: (error) => toast(error instanceof Error ? error.message : 'Could not save the context size', 'danger'),
                    },
                  )
                }
                loading={saveSettings.isPending}
                disabled={saveSettings.isPending || compact === (settings?.compactTokens ?? DEFAULT_COMPACT_TOKENS)}
              >
                Save
              </Button>
            </div>
          </div>
        </section>

        <section className={cx(tab !== 'security' && 'hidden')}>
          <SettingsIntro
            Icon={ShieldCheck}
            title="Tool permissions"
            description="Whether the assistant asks before it writes or changes files and runs commands, or only plans. In Guarded it also works outside the chat’s folder without asking, except where Sir Code keeps its own keys; Auto mode asks about nothing. Your next message in any chat uses it. A reply that runs already keeps its mode; change that beside the message box of its chat."
          />
          <div role="radiogroup" aria-label="Tool permissions" className="mt-3 space-y-2">
            {approvalOptions.map((option) => {
              const selected = (approvalOptions.some((known) => known.id === approvals) ? approvals : 'ask') === option.id
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => void changeApprovals(option.id)}
                  className={cx(
                    'flex w-full items-start gap-3 rounded-card bg-surface p-4 text-left shadow-card transition-colors',
                    selected ? 'ring-1 ring-line-strong' : 'hover:bg-surface-2',
                  )}
                >
                  <option.Icon className={cx('mt-0.5 size-4 shrink-0', option.id === 'all' ? 'text-warning' : 'text-muted')} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium">{option.name}</span>
                    <span className="mt-0.5 block text-[12.5px] leading-relaxed text-faint">{option.description}</span>
                  </span>
                  {selected && <Check className="mt-0.5 size-4 shrink-0 text-fg" />}
                </button>
              )
            })}
          </div>
          <p className="mt-2 text-[11.5px] text-faint">The same choice sits in the composer, next to the model picker.</p>
          {tab === 'security' && <PermissionRules />}
          <div className="mt-8">
            <SettingsIntro Icon={MapPin} title="Privacy" description="With each message the model is told its own name and the date and time. It can also be told roughly where you are." />
            <div className="mt-3 flex items-center gap-4 rounded-card bg-surface p-4 shadow-card">
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium">Share approximate location</p>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-faint">Time zone, country and, where the network tells it, city. Never your address. Off: the model gets none of these.</p>
              </div>
              <Switch
                label="Share approximate location"
                on={settings?.shareLocation !== false}
                disabled={saveSettings.isPending}
                onChange={(shareLocation) => saveSettings.mutate({ shareLocation }, { onError: (error) => toast(error instanceof Error ? error.message : 'Could not save this', 'danger') })}
              />
            </div>
          </div>
        </section>

        <div className={cx(tab !== 'notifications' && 'hidden')}>
          <NotificationSettings />
        </div>

        {/* Made when opened: what they typed, and a code, should not wait behind another page. */}
        {tab === 'account' && <AccountSettings />}
        {tab === 'sync' && <SyncSettings />}

        <div className={cx(tab !== 'phone' && 'hidden')}>
          <PhoneSettings />
        </div>

        <div className={cx(tab !== 'browser' && 'hidden')}>
          <BrowserSettings />
        </div>

        <div className={cx(tab !== 'search' && 'hidden')}>
          <SearchSettings />
        </div>

        {!byComputer() && (
          <div className={cx(tab !== 'providers' && 'hidden')}>
            <ProvidersSettings />
          </div>
        )}

        <section className={cx(tab !== 'shortcuts' && 'hidden')}>
          <SettingsIntro
            Icon={Keyboard}
            title="Shortcuts"
            description="Keyboard commands for moving around Sir Code and capturing what is on screen. Global shortcuts work while the desktop app is running, even when another application is in front."
          />
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.name} className="mt-4">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-faint">{group.name}</h3>
              <ul className="mt-2 divide-y divide-line rounded-card bg-surface shadow-card">
                {group.items.map((item) =>
                  item.label === SHOT_LABEL && desktop()?.shot ? (
                    <ShotShortcut key={item.label} />
                  ) : (
                    <li key={item.label} className="flex items-center gap-4 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-[13.5px] font-medium">{item.label}</p>
                        {item.description && <p className="mt-0.5 text-[12px] leading-relaxed text-faint">{item.description}</p>}
                      </div>
                      <kbd className="shrink-0 rounded-[6px] border border-line bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-muted">
                        {item.keys.join(' + ')}
                      </kbd>
                    </li>
                  ),
                )}
              </ul>
            </div>
          ))}
        </section>
        {tab === 'voice' && <VoiceSettings />}

        <section className={cx((tab !== 'general' || byComputer()) && 'hidden')}>
          <SettingsIntro
            Icon={Users}
            title="Subagents"
            description="How deeply helpers may start helpers. Your chat is level 0; a subagent it starts is level 1. Every level can do the same work, which multiplies what one message can set going, so keep it low unless you need more."
          />
          <div className="mt-3 rounded-card bg-surface p-4 shadow-card">
            <div role="radiogroup" aria-label="Maximum subagent nesting" className="flex flex-wrap gap-2">
              {Array.from({ length: MAX_SUBAGENT_DEPTH - MIN_SUBAGENT_DEPTH + 1 }, (_, index) => MIN_SUBAGENT_DEPTH + index).map((depth) => (
                <button
                  key={depth}
                  type="button"
                  role="radio"
                  aria-checked={subagents === depth}
                  onClick={() => changeSubagentDepth(depth)}
                  disabled={saveSettings.isPending}
                  className={cx(
                    'min-w-11 rounded-tile border px-3 py-1.5 text-[13px] font-medium transition-colors',
                    subagents === depth ? 'border-fg bg-fg text-bg' : 'border-line bg-surface-2 text-muted hover:text-fg',
                  )}
                >
                  {depth === 0 ? 'Off' : depth}
                </button>
              ))}
            </div>
            <p className="mt-3 text-[12px] leading-relaxed text-faint">
              {subagents === 0
                ? 'Subagents are off: the assistant does the work itself.'
                : `Up to ${subagents} level${subagents === 1 ? '' : 's'} deep. ${subagents === 1 ? 'Subagents cannot start more subagents.' : 'A subagent can start the next level.'}`}
            </p>
            <div className="mt-4 border-t border-line pt-4">
              <p className="text-[12.5px] font-medium">Working at once</p>
              <p className="mt-1 text-[12px] leading-relaxed text-faint">
                The most helpers this chat may have running at the same time. 0 turns subagents off and ∞ leaves the count unlimited.
                Each one can use tools and spend tokens, so this keeps one message from starting too much work.
              </p>
              <div role="radiogroup" aria-label="Maximum subagents working at once" className="mt-3 flex flex-wrap gap-2">
                {SUBAGENT_LIMIT_STOPS.map((count) => (
                  <button
                    key={count}
                    type="button"
                    role="radio"
                    aria-checked={subagentLimit === count}
                    onClick={() => changeSubagentLimit(count)}
                    disabled={saveSettings.isPending}
                    className={cx(
                      'min-w-11 rounded-tile border px-3 py-1.5 text-[13px] font-medium transition-colors',
                      subagentLimit === count ? 'border-fg bg-fg text-bg' : 'border-line bg-surface-2 text-muted hover:text-fg',
                    )}
                  >
                    {subagentLimitLabel(count)}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[12px] text-faint">
                Default is {DEFAULT_SUBAGENT_LIMIT}. The limit applies to this chat's helpers, including the ones started by another helper.
                Parallel chats have their own allowance and never count toward it.
              </p>
            </div>
          </div>
        </section>

        <section className={cx((tab !== 'general' || byComputer()) && 'hidden')}>
          <SettingsIntro title="Goals" description="After each reply to a /goal, a model checks whether the goal is met. A cheaper one saves tokens; a stronger one judges better." />
          <div className="mt-3 rounded-card bg-surface p-4 shadow-card">
            <div role="radiogroup" aria-label="Model that checks goals" className="flex flex-wrap items-center gap-2">
              {[true, false].map((own) => (
                <button
                  key={String(own)}
                  type="button"
                  role="radio"
                  aria-checked={own === !settings?.goalModel}
                  onClick={() => own !== !settings?.goalModel && changeGoalModel(own ? '' : firstModel)}
                  disabled={saveSettings.isPending}
                  className={cx(
                    'rounded-tile border px-3 py-1.5 text-[13px] font-medium transition-colors',
                    own === !settings?.goalModel ? 'border-fg bg-fg text-bg' : 'border-line bg-surface-2 text-muted hover:text-fg',
                  )}
                >
                  {own ? 'The chat’s model' : 'Another model'}
                </button>
              ))}
              {settings?.goalModel && <ModelPicker noAgent value={settings.goalModel} onChange={changeGoalModel} disabled={saveSettings.isPending} />}
            </div>
          </div>
        </section>

        <div className={cx((tab !== 'general' || byComputer()) && 'hidden')}>
          <AlwaysOnTools />
        </div>

        <div className={cx(tab !== 'general' && 'hidden')}>
          <Projects />
        </div>

        <div className={cx(tab !== 'memory' && 'hidden')}>
          <MemorySettings />
        </div>

        <section className={cx((tab !== 'general' || isPhone()) && 'hidden')}>
          <SettingsIntro Icon={Link2} title="Connections" description="The services this window is using. A key stays on the server and is never sent to the page." />
          <ul className="mt-3 divide-y divide-line rounded-card border border-line/70 bg-surface shadow-card">
            {connections.map((item) => (
              <li key={item.label} className="flex min-h-13 items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium">{item.label}</span>
                  <span className="block truncate text-[12px] text-faint">{item.detail}</span>
                </span>
                {item.action}
                <Badge tone={item.ok ? 'success' : 'neutral'}>{item.ok ? 'Connected' : 'Not set'}</Badge>
              </li>
            ))}
          </ul>
        </section>

        <section className={cx(tab !== 'data' && 'hidden')}>
          <SettingsIntro Icon={Database} title="Data" description={inPhone() ? 'Your chats on this phone. There is no other copy, so removing them cannot be undone.' : noComputer() ? 'Your chats in the cloud, the same on every device you sign in on. Removing them cannot be undone.' : 'Chats and messages stored by this window. Removing them cannot be undone.'} />
          <div className="mt-3 flex items-center justify-between gap-4 rounded-card border border-danger/25 bg-danger-soft/35 p-4 shadow-card">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-[8px] bg-danger-soft text-danger">
                <Trash2 className="size-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-[13.5px] font-medium">Delete all chats</p>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-faint">Removes every conversation and message for good{noComputer() && !inPhone() && ', also from your other devices'}.</p>
              </div>
            </div>
            <Button variant="danger" onClick={() => setConfirm(true)}>
              Delete
            </Button>
          </div>
          {tab === 'data' && <UninstallSettings />}
        </section>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Delete all chats?"
        description={synced ? 'Every conversation is removed for good, here and in the place where your chats are synced, so from your other computers too.' : 'Every conversation is removed for good.'}
        confirmLabel="Delete everything"
        loading={clear.isPending}
        onConfirm={() =>
          clear.mutate(undefined, {
            onSuccess: () => {
              setConfirm(false)
              toast('All chats deleted')
              navigate('/')
            },
            onError: () => toast('Could not delete your chats', 'danger'),
          })
        }
      />
    </div>
  )
}

const BROWSER_ROWS: { key: keyof WebSettings; name: string; description: string }[] = [
  { key: 'cursor', name: 'Show the cursor', description: 'Draw a pointer in the Browser app where the agent is working.' },
  { key: 'movement', name: 'Cursor movement', description: 'Glide to the spot like a hand. Off: the cursor appears where the agent clicks, without moving.' },
  { key: 'humanizer', name: 'Humanizer', description: 'Human-like timing and small corrections in the real click. The cursor does not show it; the page still sees it.' },
  { key: 'direction', name: 'Direction animation', description: 'Animate the cursor flipping when it changes direction.' },
  { key: 'shock', name: 'Click shake', description: 'A short shake of the cursor on every agent click.' },
  { key: 'glow', name: 'Click glow', description: 'A soft, see-through yellow glow on every agent click.' },
]

/** How the agent's actions look in the sidebar browser. */
function BrowserSettings() {
  const [settings, setSettings] = useState<WebSettings>(readWebSettings)
  useEffect(() => subscribeWebSettings(setSettings), [])
  const toggle = (key: keyof WebSettings) => {
    const next = { ...settings, [key]: !settings[key] }
    setSettings(next)
    writeWebSettings(next)
  }
  return (
    <section>
      <SettingsIntro
        Icon={Globe}
        title="Browser"
        description="How the agent appears while it uses the Browser app in the right sidebar. These settings apply to this window."
      />
      <div className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
        {BROWSER_ROWS.map((row) => (
          <div key={row.key} className="flex items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-medium">{row.name}</p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-faint">{row.description}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings[row.key]}
              aria-label={row.name}
              onClick={() => toggle(row.key)}
              className={cx(
                'relative h-5 w-9 shrink-0 rounded-full transition-colors',
                settings[row.key] ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong',
              )}
            >
              <span
                className={cx(
                  'absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]',
                  settings[row.key] ? 'left-[18px]' : 'left-0.5',
                )}
              />
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

/** The projects used last; everything about one is on its own page. */
function Projects() {
  const { data } = useProjects()
  const conversations = useConversations().data?.items ?? []
  const { create } = useProjectDialogs()
  const projects = data?.items ?? []
  return (
    <section>
      <SettingsIntro
        Icon={Folder}
        title="Projects"
        description="Chats in a project share its folder, instructions, memory and secrets."
        action={
          <Button size="sm" onClick={() => create()}>
            <Plus />
            New project
          </Button>
        }
      />
      {projects.length ? (
        <ul className="mt-3 divide-y divide-line overflow-hidden rounded-card bg-surface shadow-card">
          {projectsByActivity(projects, conversations)
            .slice(0, 5)
            .map((project) => (
              <li key={project.id}>
                <Link to={`/projects/${project.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2">
                  <Folder className="size-4 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">{project.name}</span>
                    <span className="block truncate font-mono text-[11.5px] text-faint">{project.path || 'No folder'}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-faint" />
                </Link>
              </li>
            ))}
          {projects.length > 5 && (
            <li>
              <Link to="/projects" className="flex items-center px-4 py-3 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg">
                All {projects.length} projects
              </Link>
            </li>
          )}
        </ul>
      ) : (
        <p className="mt-3 rounded-card bg-surface p-4 text-[13px] text-faint shadow-card">No projects yet.</p>
      )}
    </section>
  )
}
