import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, SquareTerminal } from 'lucide-react'
import { useState } from 'react'

import { api } from '../lib/api'
import { desktop } from '../lib/desktop'
import { TerminalApp } from './TerminalApp'
import { Badge, Button, Input, useToast } from './ui'

export type ClaudeCardStatus = {
  enabled: boolean
  state?: 'missing' | 'old' | 'signed_out' | 'ready'
  path?: string
  version?: string
  needs?: string
  apiKey?: boolean
  models?: { name: string }[]
  problem?: string
}

/** The line that runs a part of Claude Code in a shell. */
export const claudeLine = (program: string, shell: string, rest: string) => {
  const quoted = /^[\w./:\\~-]+$/.test(program) ? program : `"${program}"`
  return `${quoted !== program && /powershell|pwsh/i.test(shell) ? '& ' : ''}${quoted} ${rest}`
}

const SIGNS = {
  missing: { tone: 'neutral', text: 'Not found' },
  old: { tone: 'warning', text: 'Too old' },
  signed_out: { tone: 'warning', text: 'Signed out' },
  ready: { tone: 'success', text: 'Ready' },
} as const

/**
 * Claude Agent: the person's own Claude Code answers in the chats of this app.
 * Signing in and updating are its own commands, run in a terminal where the
 * person sees them; nothing of the sign-in passes through the app.
 */
export function ClaudeAgentCard({ onChange }: { onChange: () => void }) {
  const client = useQueryClient()
  const toast = useToast()
  const { data, isLoading } = useQuery({ queryKey: ['claude-agent'], queryFn: () => api<ClaudeCardStatus>('/providers/claude'), staleTime: 30_000 })
  const [busy, setBusy] = useState(false)
  const [path, setPath] = useState<string | null>(null)
  const [asked, setAsked] = useState<{ count: number; rest: string } | null>(null)
  const inTerminal = Boolean(desktop()?.terminal)

  if (isLoading || !data?.enabled) return null
  const state = data.state ?? 'missing'

  const take = (status: ClaudeCardStatus) => {
    client.setQueryData(['claude-agent'], status)
    onChange()
  }
  const act = async (work: () => Promise<ClaudeCardStatus>) => {
    setBusy(true)
    try {
      const status = await work()
      take(status)
      return status
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Claude Code could not be checked.', 'danger')
      return null
    } finally {
      setBusy(false)
    }
  }
  const check = () =>
    void act(() => api<ClaudeCardStatus>('/providers/claude?again=1')).then((status) => {
      if (status?.state === 'ready') setAsked(null)
    })
  const savePath = () =>
    void act(() => api<ClaudeCardStatus>('/providers/claude', { method: 'PUT', json: { path: path ?? '' } })).then((status) => {
      if (status && status.state !== 'missing') setPath(null)
    })
  const run = (rest: string) => setAsked((before) => ({ count: (before?.count ?? 0) + 1, rest }))

  return (
    <div className="rounded-card border border-line bg-surface p-4 shadow-card">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-tile bg-surface-2 text-fg">
          <SquareTerminal className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-semibold">Claude Agent</h3>
            <Badge tone={SIGNS[state].tone}>{SIGNS[state].text}</Badge>
            {state === 'ready' && data.apiKey && <Badge tone="warning">Uses an API key</Badge>}
          </div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
            Runs Claude Code from this computer as the agent of a chat, with your Claude account. The app asks before its tools as it does for other models. What you write and the files it reads go to Anthropic under your account.
          </p>
          {state === 'missing' && (
            <p className="mt-2 text-[12.5px] leading-relaxed text-fg">
              {data.path ? `There is no Claude Code at ${data.path}.` : 'Claude Code was not found on this computer.'} Install it from claude.com/claude-code, or enter where it is. One that is only inside WSL does not count.
            </p>
          )}
          {state === 'old' && (
            <p className="mt-2 text-[12.5px] text-fg">
              Version {data.version} is here, and {data.needs} or newer is needed.
            </p>
          )}
          {state === 'signed_out' && <p className="mt-2 text-[12.5px] text-fg">Claude Code is here, but not signed in. Its own sign-in opens in your browser.</p>}
          {state === 'ready' && data.apiKey && <p className="mt-2 text-[12.5px] text-fg">Claude Code is set up with an API key, so chats are paid from that key and not from a Claude plan.</p>}
          {data.problem && <p className="mt-2 text-[12.5px] text-danger">{data.problem}</p>}
          {state === 'ready' && (
            <p className="mt-1.5 break-words text-[12px] text-faint">
              Version {data.version}
              {data.models?.length ? ` · ${data.models.map(({ name }) => name).join(', ')}` : ''}
            </p>
          )}
          {state !== 'missing' && data.path && <p className="mt-0.5 truncate font-mono text-[11.5px] text-faint" title={data.path}>{data.path}</p>}

          {path !== null && (
            <form
              className="mt-3 flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                savePath()
              }}
            >
              <Input value={path} onChange={(event) => setPath(event.target.value)} aria-label="Path of Claude Code" placeholder="Full path of claude. Empty looks for it again." className="min-w-0 flex-1 basis-64 font-mono text-[12px]" />
              <Button size="sm" type="submit" variant="primary" loading={busy}>
                Use this path
              </Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => setPath(null)}>
                Cancel
              </Button>
            </form>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {state === 'signed_out' && (
              <Button size="sm" variant="primary" disabled={!inTerminal} onClick={() => run('auth login')}>
                Sign in
              </Button>
            )}
            {state === 'old' && (
              <Button size="sm" variant="primary" disabled={!inTerminal} onClick={() => run('update')}>
                Update
              </Button>
            )}
            <Button size="sm" loading={busy && path === null} onClick={check}>
              <RefreshCw /> Check again
            </Button>
            {path === null && (
              <Button size="sm" variant="ghost" onClick={() => setPath(state === 'missing' ? (data.path ?? '') : '')}>
                Choose the program
              </Button>
            )}
          </div>

          {asked && data.path && (
            <div className="mt-3">
              <div className="flex h-56 flex-col overflow-hidden rounded-tile border border-line">
                <TerminalApp command={{ count: asked.count, of: (shell) => claudeLine(data.path!, shell, asked.rest) }} />
              </div>
              <p className="mt-1.5 text-[12px] text-muted">When it is done, choose “Check again”.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
