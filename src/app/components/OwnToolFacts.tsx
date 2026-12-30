// All of an own tool, for the person who decides whether it may run: on the
// Plugins page and on the agent's card. Nothing is shortened, and characters
// that would hide something are spelled out.

import type { ReactNode } from 'react'

import { visibleText, type OwnDiffLine, type OwnParameter, type OwnProposal, type OwnTool } from '../../shared/ownTools'
import { cx } from '../lib/cx'

export const Heading = ({ children }: { children: ReactNode }) => <h3 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">{children}</h3>
export const codeBox = 'whitespace-pre-wrap break-words rounded-control border border-line bg-surface-2/50 p-3 font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere]'

export const hostOf = (address: string): string => {
  try {
    return new URL(address).host
  } catch {
    return ''
  }
}

/** What a yes to this tool means, in a sentence or two. */
export function meaning(tool: OwnTool): string {
  if (tool.kind === 'api') return `It sends requests to ${hostOf(tool.address)}${tool.secret ? `, with your secret ${tool.secret}` : ''}. What the agent fills in goes there too.`
  return `It runs this program on your computer with your rights: it can do anything you can.${tool.secrets.length ? ` It gets the value of ${tool.secrets.join(', ')}.` : ''}`
}

function Parameters({ list }: { list: OwnParameter[] }) {
  if (!list.length) return null
  return (
    <ul className="mt-1.5 space-y-1">
      {list.map((entry) => (
        <li key={entry.name} className="text-[12px] leading-snug text-muted [overflow-wrap:anywhere]">
          <code className="text-fg">{entry.name}</code> <span className="text-faint">{[entry.type, entry.in, entry.required && 'needed'].filter(Boolean).join(', ')}</span>
          {entry.description && ` · ${visibleText(entry.description)}`}
        </li>
      ))}
    </ul>
  )
}

export function ToolFacts({ tool, script }: { tool: OwnTool; script: string }) {
  const lines = script.trimEnd().split('\n').length
  return (
    <div className="space-y-4">
      <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere]">{visibleText(tool.description)}</p>
      {tool.kind === 'api' ? (
        <>
          <section className="space-y-2">
            <Heading>Address</Heading>
            <pre className={codeBox}>{tool.address}</pre>
            <p className="text-[12px] text-muted">
              Secret: {tool.secret ? <code className="text-fg">{tool.secret}</code> : 'none'}
            </p>
          </section>
          <section className="space-y-2">
            <Heading>Actions ({tool.actions.length})</Heading>
            <ul className="divide-y divide-line rounded-control border border-line">
              {tool.actions.map((action) => (
                <li key={action.name} className="px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <code className="min-w-0 flex-1 break-all text-[12px] font-medium">{action.name}</code>
                    <span className={cx('shrink-0 text-[11px]', action.reads ? 'text-faint' : 'text-warning')}>{action.reads ? 'Only reads' : 'Changes things'}</span>
                  </div>
                  <p className="mt-0.5 font-mono text-[11.5px] text-muted [overflow-wrap:anywhere]">
                    {action.method} {visibleText(action.path)}
                  </p>
                  <p className="mt-1 text-[12px] leading-relaxed text-muted [overflow-wrap:anywhere]">{visibleText(action.description)}</p>
                  <Parameters list={action.parameters} />
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <>
          <section className="space-y-1">
            <Heading>{tool.language === 'python' ? 'Python program' : 'JavaScript program'}</Heading>
            <p className="text-[12px] text-muted">
              Stops after {tool.timeout} seconds. Secrets: {tool.secrets.length ? tool.secrets.join(', ') : 'none'}.
            </p>
            <Parameters list={tool.parameters} />
          </section>
          <p className="text-[12px] text-faint">{lines === 1 ? 'One line' : `${lines} lines`}, all shown</p>
          <pre className={codeBox} aria-label="Program" data-own-script>
            {visibleText(script)}
          </pre>
        </>
      )}
    </div>
  )
}

const AROUND = 3
/** The changed lines with a few around them. */
function Diff({ title, lines }: { title: string; lines: OwnDiffLine[] }) {
  if (!changed(lines)) return null
  const near = lines.map((_, at) => lines.slice(Math.max(0, at - AROUND), at + AROUND + 1).some((entry) => entry.type !== 'eq'))
  return (
    <section className="space-y-2">
      <Heading>{title}</Heading>
      <div className={cx(codeBox, 'px-0')} role="group" aria-label={`Changes: ${title}`}>
        {lines.map((entry, at) =>
          near[at] ? (
            <div key={at} className={cx('flex px-3', entry.type === 'add' ? 'bg-success-soft' : entry.type === 'del' && 'bg-danger-soft')}>
              <span className="w-4 shrink-0 select-none text-faint">
                <span aria-hidden>{entry.type === 'add' ? '+' : entry.type === 'del' ? '−' : ''}</span>
                <span className="sr-only">{entry.type === 'add' ? 'added ' : entry.type === 'del' ? 'removed ' : ''}</span>
              </span>
              <span className="min-w-0 flex-1">{visibleText(entry.line) || ' '}</span>
            </div>
          ) : near[at - 1] || at === 0 ? (
            <div key={at} className="px-3 text-faint">
              …
            </div>
          ) : null,
        )}
      </div>
    </section>
  )
}

const changed = (lines: OwnDiffLine[]) => lines.some((entry) => entry.type !== 'eq')

/** Why an update is shown whole and not as its changed lines, or null. */
const whyWhole = ({ what, before, uncompared, diff }: OwnProposal): string | null =>
  what !== 'update' || diff ? null
  : !before ? 'The version before could not be read, so all of the new one is shown.'
  : !before.allowed ? 'You have not allowed the version before this one, so all of it is shown.'
  : uncompared ? 'Too much changed to show the differences. The whole new version follows: scroll down to read it.'
  : 'This was not compared with the version before, so all of it is shown.'

/** What the agent wants to make, change or delete. */
export function Proposal({ proposal }: { proposal: OwnProposal }) {
  const { what, tool, script, source, folder, covers } = proposal
  const diff = proposal.diff && (changed(proposal.diff.definition) || changed(proposal.diff.script)) ? proposal.diff : undefined
  const whole = whyWhole({ ...proposal, diff })
  return (
    <div className="space-y-3">
      <p className="text-[12.5px] leading-snug text-muted [overflow-wrap:anywhere]">
        {what === 'delete' ? 'Its files are deleted from' : source === 'project' ? 'Only for this project, in' : 'For every chat, in'} <span className="font-mono text-[11.5px]">{folder}</span>
      </p>
      {tool && what !== 'delete' && <p className="rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed [overflow-wrap:anywhere]">{meaning(tool)}</p>}
      {covers && <p className="text-[12.5px] leading-relaxed">In this project it is used in place of yours of the same name.</p>}
      {whole && <p className="rounded-control bg-warning-soft px-3 py-2 text-[12.5px] leading-relaxed">{whole}</p>}
      {diff && (
        <>
          <Diff title="Definition" lines={diff.definition} />
          <Diff title="Program" lines={diff.script} />
        </>
      )}
      {tool &&
        (diff || what === 'delete' ? (
          <details>
            <summary className="cursor-pointer rounded-tile py-1 text-[12.5px] font-medium text-muted hover:text-fg max-md:py-3">Show the whole tool</summary>
            <div className="mt-2">
              <ToolFacts tool={tool} script={script} />
            </div>
          </details>
        ) : (
          <ToolFacts tool={tool} script={script} />
        ))}
    </div>
  )
}
