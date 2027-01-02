import { useState } from 'react'

import { mcpNames } from '../../shared/mcp'
import { isOwnTool, ownNames } from '../../shared/ownTools'
import { shownLine } from '../../shared/shownText'
import type { ApprovalRequest } from '../../shared/types'
import { byComputer, isPhone, ON_COMPUTER } from '../lib/platform'
import { noComputer } from '../lib/transport'
import { AlwaysAllow } from './AlwaysAllow'
import { CallInput } from './CallInput'
import { CallText, CallValue, type CallPart } from './CallText'
import { Proposal } from './OwnToolFacts'

/**
 * A shield with an exclamation mark, in orange: the reply is held because a
 * tool wants to change the computer. Drawn here so it keeps the thicker, more
 * deliberate look of a warning rather than a generic alert.
 */
export function ShieldAlertIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M12 2.9 19.6 6v6c0 4.4-3 7.9-7.6 9.1C7.4 19.9 4.4 16.4 4.4 12V6L12 2.9Z" />
      <path d="M12 8.2v4.4" />
      <circle cx="12" cy="15.9" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** What a yes hands over, when the call uses the person's secrets. */
export const secretWords = (tool: string, names: string[]): string => {
  const list = names.map(shownLine).join(', ')
  if (isOwnTool(tool)) return `This tool of yours uses your secret ${list}. Its address or program gets the value.`
  return tool === 'http_request'
    ? `The request carries your secret ${list}. The site gets its value.`
    : tool === 'write_env_file'
      ? `This writes ${list} into the file in plain text. Programs and people who read the file can read them.`
      : tool === 'terminal_start'
        ? `Every program in this terminal gets ${list}. It can read the value and send it anywhere.`
        : tool === 'terminal_write'
          ? `This terminal has ${list}. What is written here can read the value and send it anywhere.`
          : `This program gets ${list}. It can read the value and send it anywhere.`
}

/**
 * Shown above the composer while a reply is held: the model wants to do
 * something that changes the computer, and waits for a yes or a no.
 */
export function ApprovalCard({
  approval,
  onDecide,
}: {
  approval: ApprovalRequest
  onDecide: (decision: 'approve' | 'deny') => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [always, setAlways] = useState(false)
  const act = async (decision: 'approve' | 'deny') => {
    setBusy(true)
    setError(null)
    try {
      await onDecide(decision)
    } catch {
      setError('That decision did not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const outside = approval.kind === 'outside'
  // What the folder brings along for Claude Code, which runs by itself.
  const setup = approval.tool === 'claude_settings'
  const own = ownNames(approval.tool)
  const { own: proposal } = approval
  // A program or service we do not know: its name, and all of what it is given.
  const mcp = mcpNames(approval.tool) ?? (own ? { server: own.tool, tool: own.action } : null)
  // Only the computer may take a new tool in.
  const elsewhere = Boolean(proposal) && isPhone()
  // Words to an agent in auto mode: what they say matters, not only to whom.
  const toAgent = ['send_message', 'send_subagent_message', 'resume_subagent'].includes(approval.tool)
  const schedule = approval.tool.endsWith('_schedule') || approval.tool === 'schedule_task'
  // Work or a wider folder for another chat that reaches further than this one.
  const further = Boolean(approval.detail) && ['start_chat', 'update_chat', 'send_message'].includes(approval.tool)
  const secrets = approval.secrets ?? []
  const { message, content, prompt } = (approval.input ?? {}) as Record<string, unknown>
  // What the app says about the call. The words it carries are among its fields already.
  const words = [content, message, prompt].find((text): text is string => typeof text === 'string' && text.trim() !== '' && Boolean(approval.detail?.endsWith(`\n${text.trim()}`)))
  const said = !outside && !setup && (schedule || further || own) ? (words ? approval.detail!.slice(0, -words.trim().length - 1) : (approval.detail ?? '')) : ''
  // A name, a folder, and then when it runs and what it is told: only the folder is no prose. An own tool's is an address.
  const [title, place, ...rest] = said.split('\n')
  const about: CallPart[] = (own ? [{ text: said }] : [{ text: title, prose: true }, { text: place ?? '' }, { text: rest.join('\n'), prose: true }]).filter(({ text }) => text)
  return (
    <div className="mb-2 rounded-card border border-line bg-surface p-3 shadow-card">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-warning-soft">
          <ShieldAlertIcon className="size-4 text-warning" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium">
            {proposal ? (
              <>
                {{ create: 'Make', update: 'Change', delete: 'Delete' }[proposal.what]} the tool <span className="break-all font-mono text-[12.5px]">{proposal.name}</span>?
              </>
            ) : setup ? (
              'Let Claude use the settings of this folder?'
            ) : outside ? (
              "Work outside this chat's folder?"
            ) : (
              <>
                Allow <CallValue className="font-mono text-[12.5px]">{mcp ? mcp.tool : approval.tool}</CallValue>
                {mcp && ` from ${shownLine(mcp.server)}`}?
              </>
            )}
          </p>
          {proposal && (
            <div className="scrollbar-thin mt-1.5 max-h-[45vh] max-md:max-h-[32vh] overflow-y-auto pr-1" tabIndex={0} role="group" aria-label="The whole tool">
              <Proposal proposal={proposal} />
            </div>
          )}
          {about.map((part, index) => (
            <CallText key={index} parts={[part]} rows={8} className="mt-0.5 text-[12.5px] text-fg" />
          ))}
          {setup && <p className="mt-1 whitespace-pre-line break-all font-mono text-[12px] text-fg">{approval.detail}</p>}
          {!proposal && !setup && <CallInput tool={approval.tool} input={approval.input} outside={outside ? (approval.detail ?? '') : undefined} />}
          {approval.auto && <p className="mt-1 text-[12.5px] leading-snug text-fg">{approval.auto}</p>}
          <p className="mt-1 text-[12.5px] leading-snug text-muted">
            {approval.keys && (outside ? 'Sir Code keeps keys or settings of its own there. ' : 'This could reach the folder with Sir Code’s own keys and your sealed secrets. ')}
            {proposal
              ? elsewhere
                ? ON_COMPUTER
                : proposal.what === 'delete'
                  ? 'Chats cannot use it any more.'
                  : 'Allowing it lets exactly this version run. Each use still asks in Ask mode.'
              : secrets.length > 0 && !outside
              ? secretWords(approval.tool, secrets)
              : setup
              ? 'These files can start programs and change what Claude does here. Allow them only when you know who wrote them. It is asked once for this folder; without them Claude works all the same.'
              : approval.keys && !outside
              ? 'Allow it only if you asked for that.'
              : outside
              ? `This reply wants to use ${approval.tool} on a path outside the folder it was given. Allowing it is for this call only.`
              : schedule
                ? approval.tool === 'delete_schedule'
                  ? 'This removes the scheduled task.'
                  : 'A scheduled task starts a chat by itself, without you.'
              : further
                ? approval.tool === 'update_chat'
                  ? 'This lets the chat work in a wider place than this one.'
                  : 'This gives work to a chat that can do more than this one.'
              : toAgent
                ? 'This writes to an agent in auto mode, which can act on it without asking you.'
                : own
                ? 'This uses a tool of your own with the text above.'
                : mcp
                ? 'This sends the text above to an MCP server you connected, which acts on it.'
                : approval.tool === 'http_request' || approval.tool === 'download_file'
                ? 'This sends a request to a website.'
                : noComputer() ? 'This changes something.' : 'This changes something on your computer.'}
          </p>
        </div>
      </div>
      {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
      {always && approval.always && <AlwaysAllow offer={approval.always} onCancel={() => setAlways(false)} onSaved={() => act('approve')} />}
      <div className={always ? 'hidden' : 'mt-2.5 flex flex-wrap justify-end gap-2'}>
        <button
          type="button"
          disabled={busy}
          onClick={() => void act('deny')}
          className="h-8 rounded-control border border-line px-3 text-[12.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
        >
          Deny
        </button>
        {approval.always && !byComputer() && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setAlways(true)}
            className="h-8 rounded-control border border-line px-3 text-[12.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
          >
            Always allow…
          </button>
        )}
        {!elsewhere && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act('approve')}
            className="h-8 rounded-control bg-fg px-3 text-[12.5px] font-medium text-bg transition-colors hover:bg-fg/90 disabled:opacity-50"
          >
            Allow
          </button>
        )}
      </div>
    </div>
  )
}
