// Settings → Security: the lasting answers to "may this run?".

import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { FILES, ruleWords, type PermissionRule, type RuleEffect, type RuleScope } from '../../shared/rules'
import { useProjects } from '../lib/api'
import { byComputer } from '../lib/platform'
import { useRemoveRule, useRules, useSaveRule } from '../lib/rules'
import { Badge, Button, Dialog, Input, inputClass, Spinner, useToast } from './ui'

const EFFECTS: { id: RuleEffect; label: string; detail: string; tone: 'success' | 'warning' | 'danger' }[] = [
  { id: 'allow', label: 'Allow', detail: 'Runs without asking in Ask mode. Plan mode still changes nothing.', tone: 'success' },
  { id: 'ask', label: 'Ask', detail: 'Asks each time, in Guarded mode too. Auto mode does not ask.', tone: 'warning' },
  { id: 'deny', label: 'Block', detail: 'Stopped in every mode, before any other rule. A help against slips, not a wall: a script can still do the same.', tone: 'danger' },
]

type Kind = 'run_command' | typeof FILES | 'delete_file' | 'http_request' | 'tool'
const KINDS: { id: Kind; label: string; field: string; placeholder: string; help: string }[] = [
  { id: 'run_command', label: 'A command', field: 'Command', placeholder: 'bun test *', help: 'End it with * to take other names and files too. Options you did not type still ask, apart from a few harmless ones. Blocking or asking covers any arguments.' },
  { id: FILES, label: 'Changing files', field: 'Folder', placeholder: '~/projects/shop', help: 'Covers the file tools, not what a command does. Hidden files such as .git are always asked about.' },
  { id: 'delete_file', label: 'Deleting files', field: 'Folder', placeholder: '~/projects/shop/tmp', help: 'Single files inside the chat’s folder. A whole folder is always asked about.' },
  { id: 'http_request', label: 'Sending requests to a site', field: 'Site', placeholder: 'api.github.com', help: 'Requests that only read never ask.' },
  { id: 'tool', label: 'Another tool', field: 'Tool name', placeholder: 'mcp__github__create_issue', help: 'The exact name, as an approval shows it.' },
]
const kindOf = (rule: PermissionRule | null): Kind => (rule ? (KINDS.find((kind) => kind.id === rule.tool)?.id ?? 'tool') : 'run_command')
const EVERYWHERE = 'Everywhere'
const placeOf = (rule: PermissionRule) => (rule.scope === 'all' ? EVERYWHERE : rule.scope === 'chat' ? `Chat: ${rule.placeName}` : rule.placeName)

const label = 'block text-[12.5px] font-medium'

function RuleDialog({ rule, onClose }: { rule: PermissionRule | null; onClose: () => void }) {
  const { data: projects } = useProjects()
  const toast = useToast()
  const save = useSaveRule()
  const [effect, setEffect] = useState<RuleEffect>(rule?.effect ?? 'allow')
  const [kind, setKind] = useState<Kind>(kindOf(rule))
  const about = KINDS.find((entry) => entry.id === kind)!
  const [value, setValue] = useState(rule ? (kindOf(rule) === 'tool' ? rule.tool : rule.match) : '')
  // 'keep' leaves an edited rule in its chat or project.
  const [where, setWhere] = useState(rule && rule.scope !== 'all' ? 'keep' : 'all')
  const send = () => {
    const scope: RuleScope = where === 'all' ? 'all' : where === 'keep' ? rule!.scope : 'project'
    const site = rule && kind === 'tool' && rule.tool === value.trim() ? rule.match : ''
    save.mutate(
      { ...(rule ? { id: rule.id } : {}), effect, tool: kind === 'tool' ? value.trim() : kind, matches: [kind === 'tool' ? site : value.trim()], scope, ...(scope === 'project' && where !== 'keep' ? { projectId: where } : {}) },
      {
        onSuccess: () => {
          toast('Rule saved')
          onClose()
        },
      },
    )
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={rule ? 'Edit rule' : 'Add a rule'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={send}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
      >
        <label className={label}>
          What happens
          <select value={effect} onChange={(event) => setEffect(event.target.value as RuleEffect)} className={`${inputClass} mt-1.5`}>
            {EFFECTS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-[12px] font-normal text-faint">{EFFECTS.find((entry) => entry.id === effect)!.detail}</span>
        </label>
        <label className={label}>
          About
          <select
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as Kind)
              setValue('')
            }}
            className={`${inputClass} mt-1.5`}
          >
            {KINDS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          {about.field}
          <Input value={value} onChange={(event) => setValue(event.target.value)} placeholder={about.placeholder} className="mt-1.5 font-mono text-[13px]" autoCapitalize="off" spellCheck={false} />
          <span className="mt-1 block text-[12px] font-normal text-faint">{about.help}</span>
        </label>
        <label className={label}>
          Where
          <select value={where} onChange={(event) => setWhere(event.target.value)} className={`${inputClass} mt-1.5`}>
            {rule && rule.scope !== 'all' && <option value="keep">{placeOf(rule)}</option>}
            <option value="all">{EVERYWHERE}</option>
            {(projects?.items ?? []).map((project) => (
              <option key={project.id} value={project.id}>
                Project: {project.name}
              </option>
            ))}
          </select>
        </label>
        {save.error && <p className="text-[12.5px] text-danger">{save.error.message}</p>}
      </form>
    </Dialog>
  )
}

export function PermissionRules() {
  const toast = useToast()
  const { data, error, isPending } = useRules()
  const remove = useRemoveRule()
  // The phone's connection refuses changes to rules (electron/remote/routes.mjs).
  const fixed = byComputer()
  const [open, setOpen] = useState<PermissionRule | 'new' | null>(null)
  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="text-[14px] font-semibold">Rules</h3>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-faint">Answers that last. A block wins, then ask, then allow. Helpers follow the rules of their chat. An allowed program can do anything its own scripts say. A block is a help against slips, not a wall.{fixed && ' Rules are changed on the computer.'}</p>
        </div>
        {!fixed && (
          <Button size="sm" onClick={() => setOpen('new')}>
            <Plus /> Add rule
          </Button>
        )}
      </div>
      {isPending ? (
        <Spinner className="mt-4" />
      ) : error ? (
        <p className="mt-3 text-[13px] text-danger">{error.message}</p>
      ) : data.items.length ? (
        <ul className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
          {data.items.map((rule) => {
            const effect = EFFECTS.find((entry) => entry.id === rule.effect)!
            const words = ruleWords(rule.tool, rule.match, rule.effect)
            const name = `${words.text} ${words.code}`.trim()
            return (
              <li key={rule.id} className="flex items-start gap-3 px-4 py-3">
                <Badge tone={effect.tone} className="w-14 shrink-0 justify-center">
                  {effect.label}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] leading-6 [overflow-wrap:anywhere]">
                    {words.text} {words.code && <code className="rounded bg-surface-2 px-1 py-0.5 text-[12.5px]">{words.code}</code>}
                  </p>
                  <p className="text-[12px] text-faint [overflow-wrap:anywhere]">{placeOf(rule)}</p>
                </div>
                {!fixed && <div className="flex shrink-0 gap-0.5">
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit the rule: ${name}`} onClick={() => setOpen(rule)}>
                    <Pencil />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove the rule: ${name}`} onClick={() => remove.mutate(rule.id, { onSuccess: () => toast('Rule removed'), onError: (cause) => toast(cause.message, 'danger') })}>
                    <Trash2 />
                  </Button>
                </div>}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="mt-3 rounded-card border border-dashed border-line px-4 py-3 text-[12.5px] leading-relaxed text-faint">No rules yet. {fixed ? '' : 'Choose “Always allow” when the assistant asks, or add one here.'}</p>
      )}
      {open && <RuleDialog key={open === 'new' ? 'new' : open.id} rule={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </section>
  )
}
