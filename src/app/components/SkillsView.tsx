// Plugins → Skills: what the agent can open, where each one comes from, and
// whether it may. Off means it is not in the prompt, not found and not read.

import { FolderGit2, Package, Plus, TriangleAlert, UserRound } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'

import { sourceAddress, type SkillInfo, type SkippedSkill } from '../../shared/skills'
import { byComputer } from '../lib/platform'
import { useProjects } from '../lib/api'
import { cx } from '../lib/cx'
import { useRemoveSkills, useSkills, useSkillSwitch, useSkillText, type SkillTarget } from '../lib/skills'
import { noComputer } from '../lib/transport'
import { Markdown } from './Markdown'
import { Badge, Button, ConfirmDialog, Dialog, inputClass, Spinner, useToast } from './ui'

const REASONS: Record<SkippedSkill['reason'], string> = {
  outside: 'it leads outside its folder',
  secret: 'it holds a private key',
  unreadable: 'its SKILL.md is not a text file',
  name: 'its name cannot be typed, or another folder has the same one',
}

const CATEGORY_NAMES: Record<string, string> = { app: 'Sir Code', plan: 'Planning', code: 'Code', knowledge: 'Knowledge' }

function SkillRow({ skill, onOpen, onSwitch }: { skill: SkillInfo; onOpen: () => void; onSwitch: (on: boolean) => void }) {
  return (
    <li className="flex items-center gap-4 px-4 py-3">
      <button type="button" onClick={onOpen} className="group min-w-0 flex-1 rounded-tile text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cx('min-w-0 break-words text-[13.5px] font-medium decoration-line-strong underline-offset-2 group-hover:underline', !skill.on && 'text-muted')}>{skill.call}</span>
          {skill.userOnly && <Badge>Only when you ask</Badge>}
        </span>
        <span className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-faint">{skill.description}</span>
        {skill.note && skill.on && <span className="mt-1 block text-[12px] leading-relaxed text-muted">{skill.note}</span>}
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={skill.on}
        disabled={byComputer()}
        aria-label={`Use ${skill.call}`}
        onClick={() => onSwitch(!skill.on)}
        className={cx(
          'relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-50',
          skill.on ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong',
        )}
      >
        <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', skill.on ? 'left-[18px]' : 'left-0.5')} />
      </button>
    </li>
  )
}

function Group({ icon, title, detail, actions, children }: { icon?: ReactNode; title: string; detail?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-7">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-[14px] font-semibold [&_svg]:size-4 [&_svg]:text-faint">
            {icon}
            {title}
          </h2>
          {detail && <p className="mt-0.5 break-words text-[12px] leading-relaxed text-faint">{detail}</p>}
        </div>
        {actions && <div className="flex shrink-0 gap-2">{actions}</div>}
      </div>
      <div className="mt-2">{children}</div>
    </section>
  )
}

/** A skill's text, its sections and its files. */
function SkillPreview({ skill, target, onClose }: { skill: SkillInfo | null; target: SkillTarget; onClose: () => void }) {
  const [part, setPart] = useState('')
  const [shown, setShown] = useState(skill?.id)
  if (skill && skill.id !== shown) {
    setShown(skill.id)
    setPart('')
  }
  const text = useSkillText(target, skill?.id ?? null, part || undefined)
  const parts = skill?.sections?.map(({ id, title }) => ({ id, title })) ?? skill?.files.map((file) => ({ id: file, title: file })) ?? []
  // The header is for the app; its description is already above.
  const content = (text.data?.content ?? '').replace(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '')
  return (
    <Dialog open={skill !== null} onClose={onClose} title={skill?.call ?? ''} description={skill?.description} width={760} footer={<Button onClick={onClose}>Close</Button>}>
      {skill && (
        <div className="space-y-4">
          {(skill.path || parts.length > 0) && (
            <div className="space-y-2">
              {skill.path && <p className="break-all font-mono text-[11.5px] text-faint">{skill.path}</p>}
              {parts.length > 0 && (
                <select value={part} onChange={(event) => setPart(event.target.value)} aria-label="Part to read" className={cx(inputClass, 'sm:max-w-80')}>
                  <option value="">Main text</option>
                  {parts.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {text.isPending ? (
            <Spinner />
          ) : text.error ? (
            <p className="text-[13px] text-danger">{text.error.message}</p>
          ) : part && !/\.md$/i.test(part) && !skill.sections ? (
            <pre className="scrollbar-thin overflow-x-auto rounded-control border border-line bg-surface-2/50 p-3 font-mono text-[12px] leading-relaxed">{content}</pre>
          ) : (
            <Markdown className="prose-chat min-w-0">{content}</Markdown>
          )}
        </div>
      )}
    </Dialog>
  )
}

/** Rows by key, keys in the order they first appear. */
function groupBy(skills: SkillInfo[], key: (skill: SkillInfo) => string): [string, SkillInfo[]][] {
  const groups = new Map<string, SkillInfo[]>()
  for (const skill of skills) groups.set(key(skill), [...(groups.get(key(skill)) ?? []), skill])
  return [...groups]
}

const card = 'divide-y divide-line rounded-card bg-surface shadow-card'

export function SkillsView({ query, onInstall }: { query: string; onInstall: (address: string) => void }) {
  const toast = useToast()
  const { data: projects } = useProjects()
  const [projectId, setProjectId] = useState('')
  const target = useMemo<SkillTarget>(() => ({ projectId }), [projectId])
  const list = useSkills(target)
  const change = useSkillSwitch()
  const remove = useRemoveSkills()
  const [openId, setOpenId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<{ repo: string; names: string[] } | null>(null)

  if (list.isPending) return <Spinner className="mt-10" />
  if (!list.data) return <p className="mt-10 text-[13px] text-danger">{list.error?.message ?? 'The skills could not be loaded.'}</p>
  const { data } = list
  // A switch moves at once; the list follows.
  const pending = change.isPending ? change.variables : null
  const all = data.skills.map((skill) => (skill.id === pending?.id ? { ...skill, on: pending.on } : skill))
  const shown = all.filter((skill) => !query || `${skill.call} ${skill.description} ${skill.category} ${skill.source?.repo ?? ''}`.toLowerCase().includes(query))
  const of = (origin: SkillInfo['origin']) => shown.filter((skill) => skill.origin === origin)
  const packages = groupBy(of('installed'), (skill) => skill.source!.repo)
  const builtIn = groupBy(of('built-in'), (skill) => skill.category.replace('skills/', ''))
  const rows = (skills: SkillInfo[]) => (
    <ul className={card}>
      {skills.map((skill) => (
        <SkillRow
          key={skill.id}
          skill={skill}
          onOpen={() => setOpenId(skill.id)}
          onSwitch={(on) => change.mutate({ id: skill.id, on }, { onError: (error) => toast(error.message, 'danger') })}
        />
      ))}
    </ul>
  )
  const empty = (text: ReactNode) => <p className="rounded-card border border-dashed border-line px-4 py-3 text-[12.5px] leading-relaxed text-faint">{text}</p>
  const items = projects?.items ?? []

  return (
    <div>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <p className="max-w-2xl text-[13px] leading-relaxed text-muted">
          A skill is a procedure the agent opens when a task needs it. It sees only their categories, so many skills cost next to nothing. Start a message with <code className="rounded bg-surface-2 px-1 py-0.5 text-[12px] text-fg">/</code>{' '}
          and a skill’s name to use one yourself.
        </p>
        {byComputer() ? (
          <p className="shrink-0 text-[12.5px] text-faint">Skills are switched and installed on your computer.</p>
        ) : (
          !noComputer() && <Button variant="primary" size="sm" className="shrink-0 self-start" onClick={() => onInstall('')}>
            <Plus /> Add from GitHub
          </Button>
        )}
      </div>
      {data.offline && (
        <p className="mt-4 rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed text-fg">{noComputer() ? 'These come with Sir Code. Your own and those from GitHub work on a computer.' : 'Your own and installed skills need the Sir Code desktop app, which is not running. These are the built-in ones.'}</p>
      )}

      {!data.offline && (
        <>
          {items.length > 0 && (
            <Group
              icon={<FolderGit2 />}
              title="Project"
              detail={projectId && data.root ? `${data.root}/.sircode/skills, for everyone who works there` : 'Skills kept in a project’s .sircode/skills folder.'}
              actions={
                <select value={projectId} onChange={(event) => setProjectId(event.target.value)} aria-label="Project" className={cx(inputClass, 'h-8 w-auto max-w-56 text-[12.5px]')}>
                  <option value="">Choose a project</option>
                  {items.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              }
            >
              {of('project').length
                ? rows(of('project'))
                : projectId && empty(data.notOpen ? 'Open a chat in this project once, so the app may read its folder.' : query ? 'No match in this project.' : 'This project has no skills.')}
            </Group>
          )}
          {(of('user').length > 0 || !query) && (
            <Group icon={<UserRound />} title="Yours" detail="In ~/.sircode/skills, for every chat">
              {of('user').length ? rows(of('user')) : empty('None yet. Ask the agent to make a skill from something you explain often.')}
            </Group>
          )}
          {packages.map(([repo, skills]) => {
            // An update replaces only what changed, so the newest one tells the version.
            const source = skills.map((skill) => skill.source!).reduce((latest, one) => (one.installedAt > latest.installedAt ? one : latest))
            const whole = all.filter((skill) => skill.source?.repo === repo).map((skill) => skill.id.replace(/^user:/, ''))
            return (
              <Group
                key={repo}
                icon={<Package />}
                title={repo}
                detail={
                  <>
                    Installed at commit{' '}
                    <a href={`${source.url}/tree/${source.commit}`} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-2 hover:text-fg">
                      {source.commit.slice(0, 7)}
                    </a>{' '}
                    · {source.licence || 'no licence found'}
                  </>
                }
                actions={
                  !byComputer() && <>
                    <Button size="sm" onClick={() => onInstall(sourceAddress(source))}>
                      Check for updates
                    </Button>
                    <Button size="sm" onClick={() => setRemoving({ repo, names: whole })}>
                      Remove
                    </Button>
                  </>
                }
              >
                {rows(skills)}
              </Group>
            )
          })}
        </>
      )}
      {builtIn.length > 0 && (
        <Group title="Built in" detail="Written for Sir Code and its tools">
          <div className="space-y-4">
            {builtIn.map(([category, skills]) => (
              <div key={category}>
                <h3 className="mb-1.5 text-[12px] font-medium text-muted">{CATEGORY_NAMES[category] ?? category}</h3>
                {rows(skills)}
              </div>
            ))}
          </div>
        </Group>
      )}
      {!shown.length && query && <p className="mt-6 text-[13px] text-faint">No skill here matches “{query}”.</p>}
      {data.skipped.length > 0 && (
        <div className="mt-6 flex items-start gap-2.5 rounded-control bg-warning-soft px-3 py-2.5 text-[12.5px] leading-relaxed">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          <ul className="min-w-0 space-y-1">
            {data.skipped.map((item) => (
              <li key={item.path} className="break-words">
                <span className="break-all font-mono text-[12px]">{item.path}</span> is left out: {REASONS[item.reason]}.
              </li>
            ))}
          </ul>
        </div>
      )}

      <SkillPreview skill={all.find((skill) => skill.id === openId) ?? null} target={target} onClose={() => setOpenId(null)} />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.repo ?? ''}?`}
        description={`${removing?.names.length === 1 ? 'Its skill is' : `Its ${removing?.names.length} skills are`} deleted from ~/.sircode/skills, with any changes you made to them. You can install the package again.`}
        confirmLabel="Remove"
        loading={remove.isPending}
        onConfirm={() =>
          removing &&
          remove.mutate(removing.names, {
            onSuccess: () => {
              toast(`${removing.repo} removed`)
              setRemoving(null)
            },
            onError: (error) => toast(error.message, 'danger'),
          })
        }
      />
    </div>
  )
}
