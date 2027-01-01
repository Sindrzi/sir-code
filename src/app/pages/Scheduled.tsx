import { CalendarClock, ChevronRight, MoreHorizontal, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { worksAlone } from '../../shared/config'
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { DEFAULT_EFFORT, DEFAULT_MODEL, MAX_MESSAGE_CHARS, effortLabel, parseClaudeAgentModelId, type ApprovalMode } from '../../shared/config'
import { describeCron, isTimeZone } from '../../shared/cron'
import { describeWhen, repeatError, runTime, type Schedule, type ScheduleStatus } from '../../shared/schedules'
import { MissingModel } from '../components/ChatGptModels'
import { Badge, Button, ConfirmDialog, Dialog, Input, Menu, Spinner, inputClass, useToast } from '../components/ui'
import { useModels, useProjects } from '../lib/api'
import { cx } from '../lib/cx'
import { desktop } from '../lib/desktop'
import { bareModelName, carryEffort, effortStops, listedName, modelProviders } from '../lib/modelGroups'
import { isPhone, mayUseMode } from '../lib/platform'
import { useNeverAuto } from '../remote/session'
import { changedOnly, FOLDER, placeOf, preview, REPEATS, revived, scheduleOf, timingOf, WHOLE, whenOf, whereOf, useDeleteSchedule, useRunSchedule, useSaveSchedule, useSchedules, type Timing } from '../lib/schedules'

const STATUS: Record<Exclude<ScheduleStatus, ''>, { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }> = {
  running: { label: 'Running', tone: 'neutral' },
  waiting: { label: 'Waiting for you', tone: 'warning' },
  done: { label: 'Finished', tone: 'success' },
  error: { label: 'Failed', tone: 'danger' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  missed: { label: 'Missed', tone: 'warning' },
}
const MODES: { id: ApprovalMode; label: string; about: string }[] = [
  { id: 'ask', label: 'Ask', about: 'Waits for you before it changes something, and sends a notification.' },
  { id: 'auto', label: 'Guarded', about: 'Works without asking, also when you are away.' },
  { id: 'all', label: 'Auto', about: 'Asks about nothing and may use every secret, also when you are away.' },
  { id: 'plan', label: 'Plan', about: 'Only reads, and leaves you a plan to approve.' },
]
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const problem = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)
const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
/** Named only when it is not the person's own. */
const zoneNote = (timezone: string) => (timezone === ownZone() ? '' : ` (${timezone})`)

function Row({ schedule, onEdit, onDelete }: { schedule: Schedule; onEdit: () => void; onDelete: () => void }) {
  const toast = useToast()
  const save = useSaveSchedule()
  const run = useRunSchedule()
  const status = schedule.lastStatus ? STATUS[schedule.lastStatus] : null
  const running = schedule.lastStatus === 'running' || schedule.lastStatus === 'waiting'
  const over = !schedule.cron && !schedule.enabled
  const start = () => run.mutate(schedule.id, { onSuccess: () => toast(`“${schedule.name}” started`), onError: (error) => toast(problem(error, 'Could not start it'), 'danger') })
  return (
    <li className="p-4">
      <div className="flex items-start gap-3">
        <button type="button" onClick={onEdit} className="group min-w-0 flex-1 rounded-tile text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong">
          <span className={cx('block break-words text-[14px] font-medium decoration-line-strong underline-offset-2 group-hover:underline', !schedule.enabled && 'text-muted')}>{schedule.name}</span>
          <span className="mt-0.5 block text-[12.5px] text-muted">
            {describeWhen(schedule)}
            {zoneNote(schedule.timezone)}
          </span>
          <span className="mt-0.5 line-clamp-1 text-[12px] text-faint">{schedule.prompt}</span>
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={schedule.enabled}
          aria-label={`${schedule.name} on`}
          disabled={save.isPending}
          onClick={() =>
            // A one-time task whose time is over needs a new one first.
            over && (schedule.runOnceAt ?? 0) <= Date.now()
              ? onEdit()
              : save.mutate({ id: schedule.id, enabled: !schedule.enabled }, { onError: (error) => toast(problem(error, 'Could not change it'), 'danger') })
          }
          className={cx(
            'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
            schedule.enabled ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong',
          )}
        >
          <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', schedule.enabled ? 'left-[18px]' : 'left-0.5')} />
        </button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px]">
        <span className="text-muted">
          Next: <span className="text-fg">{schedule.nextRunAt ? runTime(schedule.nextRunAt, schedule.timezone) : over ? 'none' : 'off'}</span>
        </span>
        {status && (
          <span className="flex min-w-0 items-center gap-2">
            <Badge tone={status.tone}>{status.label}</Badge>
            {schedule.lastRunAt && <span className="text-faint">{runTime(schedule.lastRunAt, schedule.timezone)}</span>}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {schedule.lastConversationId && (
            <Link to={`/c/${schedule.lastConversationId}`} className="inline-flex h-8 items-center gap-0.5 rounded-tile px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg">
              Open chat
              <ChevronRight className="size-4" />
            </Link>
          )}
          {/* A phone could start a task in Auto this way, so the computer refuses it. */}
          {!isPhone() && (
            <Button size="sm" onClick={start} disabled={running || run.isPending}>
              <Play />
              Run now
            </Button>
          )}
          <Menu
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label={`Options for ${schedule.name}`}>
                <MoreHorizontal />
              </Button>
            }
            items={[
              { label: 'Edit', icon: <Pencil />, onSelect: onEdit },
              { label: 'Delete', icon: <Trash2 />, danger: true, onSelect: onDelete },
            ]}
          />
        </span>
      </div>
      {schedule.lastError && <p className="mt-2 text-[12px] leading-relaxed text-muted">{schedule.lastError}</p>}
    </li>
  )
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[12px] leading-relaxed text-faint">{hint}</span>}
    </label>
  )
}

function ScheduleForm({ schedule, onClose }: { schedule: Schedule | null; onClose: () => void }) {
  const toast = useToast()
  const save = useSaveSchedule()
  const known = useProjects().data?.items
  const projects = known ?? []
  const gone = Boolean(schedule?.projectId && known && !known.some((project) => project.id === schedule.projectId))
  const models = useModels().data?.items ?? []
  const [name, setName] = useState(schedule?.name ?? '')
  const [prompt, setPrompt] = useState(schedule?.prompt ?? '')
  const [timezone, setTimezone] = useState(schedule?.timezone ?? ownZone())
  const [timing, setTiming] = useState<Timing>(() => timingOf(schedule, Date.now(), ownZone()))
  const [chosenPlace, setPlace] = useState<string | null>(null)
  const place = chosenPlace ?? placeOf(schedule, gone)
  const [folder, setFolder] = useState(schedule?.workdir ?? '')
  const [model, setModel] = useState(schedule?.model ?? '')
  const [effort, setEffort] = useState(schedule?.effort || DEFAULT_EFFORT)
  const stops = effortStops(models.find((entry) => entry.id === (model || DEFAULT_MODEL)))
  const neverAuto = useNeverAuto()
  const [approvals, setApprovals] = useState<ApprovalMode>(schedule?.approvals ?? 'ask')
  const [newChat, setNewChat] = useState(schedule?.newChat ?? true)
  const [error, setError] = useState<string | null>(null)
  const change = (part: Partial<Timing>) => setTiming((current) => ({ ...current, ...part }))
  const zones = useMemo(() => [...new Set([ownZone(), schedule?.timezone ?? ownZone(), 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])], [schedule])
  const when = whenOf(schedule, timing, timezone)
  /** The time as it was needs no second look: it may be over, or from before a rule about it. */
  const sameTime = schedule !== null && when !== null && when.cron === schedule.cron && when.runOnceAt === schedule.runOnceAt && timezone === schedule.timezone
  const runs = isTimeZone(timezone) ? preview(timing, timezone, Date.now(), schedule) : []
  const wrongCron = timing.repeat === 'custom' ? repeatError(timing.cron) : null

  const submit = async () => {
    if (!prompt.trim()) return setError('Write what the task should do.')
    if (!when) return setError('Choose a date and time.')
    if (wrongCron && !sameTime) return setError(wrongCron)
    if (when.cron === null && !sameTime && !runs.length) return setError('That time has already passed. Choose a later one.')
    if (place === FOLDER && !folder.trim()) return setError('Choose a folder.')
    setError(null)
    if (approvals !== schedule?.approvals && !(await mayUseMode(approvals))) return
    const input = {
      name,
      prompt,
      ...when,
      timezone,
      ...whereOf(schedule, gone, place, folder),
      // Sent only when changed: a model that is gone must not block a new time.
      ...(model !== (schedule?.model ?? '') ? { model } : {}),
      ...(effort !== (schedule?.effort || DEFAULT_EFFORT) ? { effort } : {}),
      approvals,
      newChat,
      ...(schedule && revived(schedule, when, Date.now()) ? { enabled: true } : {}),
    }
    save.mutate(
      schedule ? { id: schedule.id, ...changedOnly(schedule, input) } : input,
      {
        onSuccess: () => {
          toast(schedule ? 'Changes saved' : 'Task scheduled')
          onClose()
        },
        onError: (failure) => setError(problem(failure, 'Could not save it.')),
      },
    )
  }
  const selected = 'bg-surface text-fg shadow-card'
  const pickFolder = desktop()?.pickFolder

  return (
    <Dialog
      open
      onClose={onClose}
      title={schedule ? 'Edit scheduled task' : 'New scheduled task'}
      width={560}
      footer={
        <>
          {error && (
            <p role="alert" className="mr-auto min-w-0 text-[12.5px] leading-snug text-danger">
              {error}
            </p>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="Morning news" />
        </Field>
        <Field label="What to do">
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            maxLength={MAX_MESSAGE_CHARS}
            rows={4}
            placeholder="Find today’s most important tech news and summarise it in five points."
            className={cx(inputClass, 'scrollbar-thin h-auto max-h-60 resize-y py-2 leading-relaxed')}
          />
        </Field>

        <fieldset>
          <legend className="mb-1.5 text-[12.5px] font-medium">When</legend>
          <div className="grid grid-cols-3 gap-0.5 rounded-control bg-surface-2 p-0.5">
            {REPEATS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={timing.repeat === id}
                // Custom starts from the simple choice before it.
                onClick={() => change({ repeat: id, ...(id === 'custom' ? { cron: scheduleOf(timing, timezone)?.cron ?? timing.cron } : {}) })}
                className={cx('h-9 rounded-tile px-1 text-[12.5px] font-medium transition-colors', timing.repeat === id ? selected : 'text-muted hover:text-fg')}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {timing.repeat === 'week' && (
              <Field label="Day">
                <select value={timing.weekday} onChange={(event) => change({ weekday: Number(event.target.value) })} className={inputClass}>
                  {WEEKDAYS.map((day, index) => (
                    <option key={day} value={(index + 1) % 7}>
                      {day}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {(timing.repeat === 'day' || timing.repeat === 'weekdays' || timing.repeat === 'week') && (
              <Field label="Time">
                <Input type="time" value={timing.time} onChange={(event) => change({ time: event.target.value })} />
              </Field>
            )}
            {timing.repeat === 'hour' && (
              <Field label="Minutes past the hour">
                <Input type="number" min={0} max={59} value={timing.minute} onChange={(event) => change({ minute: Math.min(59, Math.max(0, Math.trunc(Number(event.target.value)) || 0)) })} />
              </Field>
            )}
            {timing.repeat === 'once' && (
              <Field label="Date and time">
                <Input type="datetime-local" value={timing.once} onChange={(event) => change({ once: event.target.value })} />
              </Field>
            )}
            {timing.repeat === 'custom' && (
              <Field label="Cron" hint={wrongCron ?? describeCron(timing.cron)}>
                <Input value={timing.cron} onChange={(event) => change({ cron: event.target.value })} spellCheck={false} className="font-mono" />
              </Field>
            )}
            <Field label="Time zone">
              <select value={timezone} onChange={(event) => setTimezone(event.target.value)} className={inputClass}>
                {zones.map((zone) => (
                  <option key={zone}>{zone}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="mt-3 rounded-control bg-surface-2 px-3 py-2.5 text-[12.5px]" aria-live="polite">
            {runs.length ? (
              <p className="leading-relaxed text-muted">
                <span className="font-medium text-fg">{runs.length === 1 ? 'Runs' : 'Next'}: </span>
                {runs.map((run) => runTime(run, timezone)).join(' · ')}
              </p>
            ) : (
              <p className="text-muted">{timing.repeat === 'once' ? (sameTime ? 'This time is over. Choose a new one to run it again.' : 'Choose a time that is still to come.') : 'No run to show yet.'}</p>
            )}
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Where it works">
            <select value={place} onChange={(event) => setPlace(event.target.value)} className={inputClass}>
              <option value={WHOLE}>No folder (whole computer)</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
              {place !== WHOLE && place !== FOLDER && !projects.some((project) => project.id === place) && <option value={place}>Deleted project</option>}
              <option value={FOLDER}>Another folder</option>
            </select>
          </Field>
          <Field label="Model">
            <select
              value={model}
              onChange={(event) => {
                setModel(event.target.value)
                setEffort(carryEffort(effort, models.find((entry) => entry.id === (event.target.value || DEFAULT_MODEL))))
              }}
              className={inputClass}
            >
              <option value="">Default</option>
              {modelProviders(models.filter((entry) => !parseClaudeAgentModelId(entry.id))).map((group) => (
                <optgroup key={group.id} label={group.name}>
                  {group.models.map((entry) => (
                    <option key={entry.id} value={entry.id} disabled={!entry.available}>
                      {listedName(entry)}
                    </option>
                  ))}
                </optgroup>
              ))}
              {model && !models.some((entry) => entry.id === model) && <option value={model}>{bareModelName(model) ?? model}</option>}
            </select>
            <MissingModel model={model} next="Choose another one for this task." className="mt-1.5" />
          </Field>
          {stops.length > 0 && (
            <Field label="Thinking effort">
              <select value={effort} onChange={(event) => setEffort(event.target.value)} className={inputClass}>
                {stops.map((stop) => (
                  <option key={stop} value={stop}>
                    {stop === DEFAULT_EFFORT ? 'Default' : effortLabel(stop)}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {place === FOLDER && (
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label="Folder">
                <Input value={folder} onChange={(event) => setFolder(event.target.value)} spellCheck={false} placeholder="Full path" />
              </Field>
            </div>
            {pickFolder && <Button onClick={() => void pickFolder().then((picked) => picked && setFolder(picked))}>Browse…</Button>}
          </div>
        )}
        <Field label="Permissions" hint={neverAuto && worksAlone(approvals) ? 'This phone may not use Guarded or Auto mode. After a change to more than the name, the task asks.' : MODES.find((mode) => mode.id === approvals)?.about}>
          <select value={approvals} onChange={(event) => setApprovals(event.target.value as ApprovalMode)} className={inputClass}>
            {MODES.filter((mode) => !worksAlone(mode.id) || !neverAuto || schedule?.approvals === mode.id).map((mode) => (
              <option key={mode.id} value={mode.id}>
                {mode.label}
              </option>
            ))}
          </select>
        </Field>
        {timing.repeat !== 'once' && (
          <Field label="Chat">
            <select value={newChat ? 'new' : 'one'} onChange={(event) => setNewChat(event.target.value === 'new')} className={inputClass}>
              <option value="new">A new chat for each run</option>
              <option value="one">One chat for all runs</option>
            </select>
          </Field>
        )}
      </form>
    </Dialog>
  )
}

/** Prompts that start a chat by themselves. */
export function Scheduled() {
  const { data, isLoading, error, refetch } = useSchedules()
  const toast = useToast()
  const remove = useDeleteSchedule()
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Schedule | null>(null)
  const items = data?.items ?? []
  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 md:px-10 md:py-10">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-64">
            <h1 className="text-[28px] font-semibold tracking-tight">Scheduled</h1>
            <p className="mt-1 text-[13.5px] leading-relaxed text-muted">Tasks that start a chat by themselves. They run while Sir Code is open; one missed for less than a day runs when you open it.</p>
          </div>
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus />
            New task
          </Button>
        </header>
        {isLoading ? (
          <div className="grid place-items-center py-16">
            <Spinner />
          </div>
        ) : error && !data ? (
          <div className="mt-8 rounded-card border border-line px-6 py-10 text-center">
            <p className="text-[13.5px]">{problem(error, 'Could not load your tasks.')}</p>
            <Button className="mt-4" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : items.length ? (
          <ul className="mt-7 divide-y divide-line rounded-card bg-surface shadow-card">
            {items.map((schedule) => (
              <Row key={schedule.id} schedule={schedule} onEdit={() => setEditing(schedule)} onDelete={() => setDeleting(schedule)} />
            ))}
          </ul>
        ) : (
          <div className="mt-8 rounded-card border border-dashed border-line px-6 py-12 text-center">
            <span className="mx-auto grid size-10 place-items-center rounded-tile bg-surface-2 text-faint">
              <CalendarClock className="size-5" />
            </span>
            <p className="mt-3 text-[13.5px] font-medium">Nothing scheduled yet</p>
            <p className="mt-1 text-[12.5px] text-faint">Add a task here, or ask in a chat: “every weekday at 8, check my open pull requests”.</p>
          </div>
        )}
      </div>
      {editing && <ScheduleForm key={editing === 'new' ? 'new' : editing.id} schedule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this task?"
        description={`“${deleting?.name ?? ''}” will not run again. Chats it started stay.`}
        loading={remove.isPending}
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => setDeleting(null),
            onError: (failure) => toast(problem(failure, 'Could not delete it'), 'danger'),
          })
        }
      />
    </div>
  )
}
