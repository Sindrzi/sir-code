import { ArrowUpRight, Check, Copy, LogOut, SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { OpenCodeStatus } from '../../shared/types'
import { api } from '../lib/api'
import { Badge, Button, ConfirmDialog, Spinner, useToast } from './ui'

type SignIn = { id: string; userCode: string; url: string; interval: number; expiresIn: number }
type Poll = { status: 'approved' | 'pending' | 'slow_down' | 'denied' | 'expired' | 'error' }

/**
 * Sign in with OpenCode: the app shows a code, opencode.ai shows the same one,
 * and once the person authorizes it there the account's models are here.
 */
export function OpenCodeSignIn({ status, onChange }: { status?: OpenCodeStatus; onChange: () => void }) {
  const toast = useToast()
  const [starting, setStarting] = useState(false)
  const [signIn, setSignIn] = useState<SignIn | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const latest = useRef({ toast, onChange })
  latest.current = { toast, onChange }

  useEffect(() => {
    if (!signIn) return
    let timer = 0
    let over = false
    let wait = signIn.interval * 1_000
    const until = Date.now() + signIn.expiresIn * 1_000
    const end = (message: string | null) => {
      setSignIn(null)
      setProblem(message)
    }
    const ask = async () => {
      const { status } = await api<Poll>('/providers/opencode/poll', { method: 'POST', json: { id: signIn.id } }).catch(() => ({ status: 'error' as const }))
      if (over) return
      if (status === 'approved') {
        end(null)
        latest.current.toast('Signed in with OpenCode')
        latest.current.onChange()
        return
      }
      if (status === 'denied') return end('The sign-in was declined on OpenCode.')
      if (status === 'expired' || Date.now() > until) return end('The code ran out. Start again to get a new one.')
      if (status === 'slow_down') wait += 5_000
      timer = window.setTimeout(ask, wait)
    }
    timer = window.setTimeout(ask, wait)
    return () => {
      over = true
      window.clearTimeout(timer)
    }
  }, [signIn])

  const start = async () => {
    setStarting(true)
    setProblem(null)
    try {
      const next = await api<SignIn>('/providers/opencode/start', { method: 'POST' })
      setCopied(false)
      setSignIn(next)
      window.open(next.url, '_blank', 'noopener')
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not start the sign-in.')
    } finally {
      setStarting(false)
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(signIn!.userCode)
      setCopied(true)
    } catch {
      toast('Could not copy the code.', 'danger')
    }
  }
  const signOut = async () => {
    try {
      await api('/providers/opencode', { method: 'DELETE' })
      toast('Signed out of OpenCode')
      setLeaving(false)
      onChange()
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not sign out.', 'danger')
    }
  }

  return (
    <div className="rounded-card border border-line bg-surface p-4 shadow-card">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-tile bg-surface-2 text-fg">
          <SquareTerminal className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-semibold">OpenCode</h3>
            {status?.keyGone ? <Badge tone="warning">Sign in again</Badge> : status?.connected ? <Badge tone="success">Connected</Badge> : <Badge>Not connected</Badge>}
          </div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
            {status?.keyGone
              ? "This sign-in is no longer in the system's key manager. Sign out, then sign in again."
              : status?.connected
              ? [status.email, status.organization].filter(Boolean).join(' · ') || 'Its models are in the model picker.'
              : 'Use your OpenCode Go plan or balance without an API key. You approve a code in the browser.'}
          </p>

          {signIn && (
            <div className="mt-3 rounded-tile border border-line bg-surface-2/50 px-3 py-3" aria-live="polite">
              <p className="text-[12.5px] text-muted">Check that OpenCode shows this code, then choose Authorize there.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="select-all font-mono text-[20px] font-semibold tracking-[0.12em]">{signIn.userCode}</code>
                <Button size="sm" variant="ghost" onClick={() => void copy()}>
                  {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
              <p className="mt-2 flex items-center gap-2 text-[12px] text-muted">
                <Spinner className="size-3.5" /> Waiting for you to authorize…
              </p>
            </div>
          )}
          {problem && (
            <p role="alert" className="mt-2 text-[12.5px] text-danger">
              {problem}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {signIn ? (
              <>
                <a
                  href={signIn.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[12px] text-muted underline underline-offset-2 hover:text-fg"
                >
                  Open the page again <ArrowUpRight className="size-3" />
                </a>
                <Button size="sm" variant="ghost" onClick={() => setSignIn(null)}>
                  Cancel
                </Button>
              </>
            ) : status?.connected ? (
              <Button size="sm" onClick={() => setLeaving(true)}>
                <LogOut /> Sign out
              </Button>
            ) : (
              <Button size="sm" variant="primary" loading={starting} onClick={() => void start()}>
                Sign in with OpenCode
              </Button>
            )}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={leaving}
        onClose={() => setLeaving(false)}
        onConfirm={() => void signOut()}
        title="Sign out of OpenCode?"
        description="The saved sign-in is deleted here and ended at OpenCode. Chats using its models fall back to the built-in model."
        confirmLabel="Sign out"
      />
    </div>
  )
}
