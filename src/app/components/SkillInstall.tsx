// Installing skills from a public GitHub repository: look at an address, read
// what is there, choose, confirm. Nothing is written before the last button,
// and nothing from the package runs.

import { ChevronDown, FileCode2, ShieldAlert } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { PackageSkill } from '../../shared/skills'
import { cx } from '../lib/cx'
import { useInstallSkills, useLookAtPackage, useRemoveSkills } from '../lib/skills'
import { Badge, Button, Dialog, Input, Spinner, useToast } from './ui'

const EXAMPLE = 'https://github.com/obra/superpowers'
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`)
const FREE = /MIT|Apache|BSD|ISC|MPL|CC0|CC BY|Unlicense|GPL/i

function State({ skill }: { skill: PackageSkill }) {
  if (skill.problem) return <Badge tone="danger">Cannot be installed</Badge>
  if (skill.state === 'taken') return <Badge tone="warning">Name in use</Badge>
  if (skill.state === 'same') return <Badge>Installed</Badge>
  if (skill.state === 'changed') return <Badge tone="success">Update</Badge>
  return null
}

function SkillChoice({ skill, chosen, onToggle }: { skill: PackageSkill; chosen: boolean; onToggle: () => void }) {
  const [open, setOpen] = useState(false)
  const fixed = Boolean(skill.problem) || skill.state === 'taken' || skill.state === 'same'
  const { changes } = skill
  return (
    <li className="px-3 py-2.5">
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={chosen}
          disabled={fixed}
          onChange={onToggle}
          aria-label={skill.name}
          className="mt-1 size-4 shrink-0 accent-[var(--color-fg)] disabled:opacity-40"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 break-words text-[13px] font-medium">{skill.name}</p>
            <State skill={skill} />
          </div>
          <p className="mt-0.5 line-clamp-3 text-[12px] leading-relaxed text-muted">{skill.description || 'No description.'}</p>
          {skill.problem && <p className="mt-1 text-[12px] leading-relaxed text-danger">{skill.problem}</p>}
          {skill.state === 'taken' && !skill.problem && (
            <p className="mt-1 text-[12px] leading-relaxed text-muted">You already have a skill with this name from somewhere else. It is not replaced.</p>
          )}
          {skill.edited && <p className="mt-1 text-[12px] leading-relaxed text-warning">You changed this skill on your computer. Updating replaces your changes.</p>}
          {changes && (
            <p className="mt-1 text-[12px] leading-relaxed text-muted">
              {[changes.changed.length && `changed: ${changes.changed.join(', ')}`, changes.added.length && `added: ${changes.added.join(', ')}`, changes.removed.length && `removed: ${changes.removed.join(', ')}`]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="mt-1 inline-flex items-center gap-1 rounded text-[12px] font-medium text-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong"
          >
            <ChevronDown className={cx('size-3.5 transition-transform', open && 'rotate-180')} />
            {changes ? 'What changed' : 'Read it'} · {count(skill.files.length, 'file')}, {size(skill.bytes)}
          </button>
          {open && (
            <div className="mt-2 space-y-2">
              <pre className="scrollbar-thin max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-control border border-line bg-surface-2/50 p-3 font-mono text-[11.5px] leading-relaxed text-fg">
                {changes?.diff || skill.text}
              </pre>
              <p className="break-words text-[11.5px] leading-relaxed text-faint">Files: {skill.files.join(', ')}</p>
              {skill.left.length > 0 && <p className="break-words text-[11.5px] leading-relaxed text-faint">Left out: {skill.left.join(', ')}</p>}
            </div>
          )}
          {skill.scripts.length > 0 && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[11.5px] leading-relaxed text-muted">
              <FileCode2 className="mt-0.5 size-3.5 shrink-0 text-faint" />
              <span className="min-w-0 break-words">
                Includes {count(skill.scripts.length, 'script')}: {skill.scripts.join(', ')}. Saved as a file, not run.
              </span>
            </p>
          )}
        </div>
      </div>
    </li>
  )
}

/** `address` null: closed. An address is looked at right away; '' asks for one. */
export function SkillInstall({ address, onClose }: { address: string | null; onClose: () => void }) {
  const toast = useToast()
  const look = useLookAtPackage()
  const install = useInstallSkills()
  const remove = useRemoveSkills()
  const [typed, setTyped] = useState('')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const { mutate: lookAt, reset } = look
  const found = look.data
  const updating = Boolean(found?.skills.some((skill) => skill.state === 'same' || skill.state === 'changed'))

  const start = (where: string) => {
    if (!where.trim()) return
    setChosen(new Set())
    lookAt(where.trim(), {
      onSuccess: (result) => {
        const changed = result.skills.filter((skill) => skill.state === 'changed' && !skill.edited && !skill.problem)
        const fresh = result.skills.filter((skill) => skill.state === 'new' && !skill.problem)
        // An update offers what changed; a first install, everything.
        const known = result.skills.some((skill) => skill.state === 'same' || skill.state === 'changed')
        setChosen(new Set((known ? changed : fresh).map((skill) => skill.name)))
      },
    })
  }
  useEffect(() => {
    if (address === null) return
    setTyped(address)
    reset()
    if (address) start(address)
    // Only a newly opened dialog looks by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])

  const toggle = (name: string) =>
    setChosen((before) => {
      const next = new Set(before)
      if (!next.delete(name)) next.add(name)
      return next
    })

  const save = () => {
    if (!found || !chosen.size) return
    install.mutate(
      { address: typed.trim(), commit: found.commit, names: [...chosen] },
      {
        onSuccess: () => {
          toast(`${count(chosen.size, 'skill')} saved from ${found.repo}`)
          onClose()
        },
      },
    )
  }
  const problem = look.error ?? install.error ?? remove.error
  // What there is to decide comes first.
  const order = { changed: 0, new: 1, taken: 2, same: 3 }
  const sorted = [...(found?.skills ?? [])].sort((a, b) => order[a.state] - order[b.state])
  const selectable = found?.skills.filter((skill) => !skill.problem && (skill.state === 'new' || skill.state === 'changed')) ?? []

  return (
    <Dialog
      open={address !== null}
      onClose={onClose}
      title={updating ? `Update from ${found?.repo}` : 'Add skills from GitHub'}
      description={found ? undefined : 'A public repository with SKILL.md folders in it.'}
      width={680}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} loading={install.isPending} disabled={!found || !chosen.size}>
            {chosen.size ? `${updating ? 'Save' : 'Install'} ${count(chosen.size, 'skill')}` : updating ? 'Save' : 'Install'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault()
          start(typed)
        }}
      >
        <Input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={EXAMPLE} aria-label="GitHub address" spellCheck={false} />
        <Button type="submit" loading={look.isPending} disabled={!typed.trim()} className="shrink-0">
          Show skills
        </Button>
      </form>

      {problem && (
        <p role="alert" className="mt-3 rounded-control bg-danger-soft px-3 py-2 text-[12.5px] leading-relaxed text-danger">
          {problem.message}
        </p>
      )}
      {look.isPending && (
        <div className="mt-6 flex items-center gap-2 text-[13px] text-muted" role="status">
          <Spinner className="size-4" /> Fetching the list from GitHub…
        </div>
      )}

      {found && !look.isPending && (
        <div className="mt-4 space-y-4">
          <div className="flex items-start gap-2.5 rounded-control bg-warning-soft px-3 py-2.5 text-[12.5px] leading-relaxed text-fg">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <p className="min-w-0">
              A skill is a set of instructions from its author that the agent will follow. Install only what you trust, and read it first. Installing saves files and runs nothing. A skill grants no
              permissions: the agent still asks as your mode says.
            </p>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
            <dt className="text-faint">From</dt>
            <dd className="min-w-0 break-words">
              <a href={`${found.url}/tree/${found.commit}`} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-2 hover:decoration-fg">
                {found.repo}
              </a>{' '}
              <span className="text-faint">at commit {found.commit.slice(0, 7)}</span>
            </dd>
            <dt className="text-faint">Licence</dt>
            <dd className={cx('min-w-0 break-words', !FREE.test(found.licence) && 'text-warning')}>
              {found.licence || 'None found. Without one, the author has not said you may use it.'}
            </dd>
            <dt className="text-faint">Saved to</dt>
            <dd className="min-w-0 break-words font-mono text-[12px]">~/.sircode/skills</dd>
          </dl>
          <section>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">{count(found.skills.length, 'skill')}</h3>
              {selectable.length > 1 && (
                <button
                  type="button"
                  className="rounded text-[12px] font-medium text-muted hover:text-fg"
                  onClick={() => setChosen(chosen.size === selectable.length ? new Set() : new Set(selectable.map((skill) => skill.name)))}
                >
                  {chosen.size === selectable.length ? 'Choose none' : 'Choose all'}
                </button>
              )}
            </div>
            {updating && !selectable.length && <p className="mt-2 text-[12.5px] text-muted">Everything here is up to date.</p>}
            <ul className="mt-2 divide-y divide-line rounded-control border border-line">
              {sorted.map((skill) => (
                <SkillChoice key={skill.name} skill={skill} chosen={chosen.has(skill.name)} onToggle={() => toggle(skill.name)} />
              ))}
            </ul>
          </section>
          {found.gone.length > 0 && (
            <div className="flex flex-col gap-2 rounded-control border border-line px-3 py-2.5 sm:flex-row sm:items-center">
              <p className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-muted">No longer in the package, still on your computer: {found.gone.join(', ')}.</p>
              <Button size="sm" loading={remove.isPending} onClick={() => remove.mutate(found.gone, { onSuccess: () => start(typed) })}>
                Remove
              </Button>
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}
