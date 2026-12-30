import { ArrowLeft, GitBranch, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import type { GitCommit, GitStatus } from '../lib/desktop'
import { desktop } from '../lib/desktop'
import { cx } from '../lib/cx'

const STATUS_NAMES: Record<string, string> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  U: 'conflict',
  '?': 'untracked',
  '!': 'ignored',
}

const lineClass = (line: string) =>
  line.startsWith('+++') || line.startsWith('---')
    ? 'text-[#b9b3a6]'
    : line.startsWith('@@')
      ? 'text-[#79b8ff]'
      : line.startsWith('+')
        ? 'text-[#8fd18b]'
        : line.startsWith('-')
          ? 'text-[#e08a84]'
          : line.startsWith('diff ') || line.startsWith('index ')
            ? 'text-faint'
            : 'text-[#e8e3d8]'

/** The Diff app: git status, recent commits and their patches, read-only. */
export function DiffApp() {
  const bridge = desktop()
  const git = bridge?.git
  const [folder, setFolder] = useState('')
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [commits, setCommits] = useState<GitCommit[]>([])
  const [view, setView] = useState<'changes' | 'commits'>('changes')
  const [diff, setDiff] = useState<{ title: string; text: string } | null>(null)
  const [error, setError] = useState<string | null>(git ? null : 'Diff opens in the desktop app.')
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    if (!git || !folder) return
    setLoading(true)
    setError(null)
    try {
      const [nextStatus, nextLog] = await Promise.all([git.status(folder), git.log(folder, 30)])
      setStatus(nextStatus)
      setCommits(nextLog.commits ?? [])
      if (!nextStatus.repo) {
        const { error: why } = nextStatus
        setError(!why || /not a git repository/i.test(why) ? 'This folder has no git repository, so there are no changes to show.' : why)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read git.')
    } finally {
      setLoading(false)
    }
  }, [git, folder])

  useEffect(() => {
    if (!bridge) return
    bridge
      .workspace()
      .then((workspace) => setFolder(workspace))
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'Could not find the workspace.'))
  }, [bridge])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const openFile = async (file: string, staged = false) => {
    if (!git) return
    setLoading(true)
    try {
      const result = await git.diff(folder, { file, staged })
      setDiff({ title: `${file}${staged ? ' (staged)' : ''}`, text: result.diff })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read the diff.')
    } finally {
      setLoading(false)
    }
  }

  const openCommit = async (commit: GitCommit) => {
    if (!git) return
    setLoading(true)
    try {
      const result = await git.diff(folder, { commit: commit.hash })
      setDiff({ title: `${commit.hash} ${commit.subject}`, text: result.diff })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read the commit.')
    } finally {
      setLoading(false)
    }
  }

  const files = status?.files ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-line px-2">
        {diff ? (
          <>
            <button
              type="button"
              onClick={() => setDiff(null)}
              aria-label="Back to git"
              className="grid size-6 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <ArrowLeft className="size-3.5" />
            </button>
            <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium" title={diff.title}>
              {diff.title}
            </span>
          </>
        ) : (
          <>
            <GitBranch className="size-3.5 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint" title={status?.root ?? folder}>
              {status?.branch ?? 'git'}
              {status?.ahead ? ` ↑${status.ahead}` : ''}
              {status?.behind ? ` ↓${status.behind}` : ''}
            </span>
            <button
              type="button"
              onClick={() => void refresh()}
              aria-label="Refresh git"
              className="grid size-6 shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <RefreshCw className={cx('size-3', loading && 'animate-spin')} />
            </button>
          </>
        )}
      </div>
      {error && !status?.repo ? (
        <p className="px-3 py-3 text-[12px] leading-relaxed text-faint">{error}</p>
      ) : diff ? (
        <div className="scrollbar-thin min-h-0 flex-1 overflow-auto bg-[#171614] px-2 py-2">
          <pre className="font-mono text-[10.5px] leading-relaxed">
            {diff.text.split('\n').map((line, index) => (
              <div key={index} className={cx('whitespace-pre-wrap break-words', lineClass(line))}>
                {line || ' '}
              </div>
            ))}
          </pre>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5">
            {(['changes', 'commits'] as const).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                className={cx(
                  'h-6 flex-1 rounded-[6px] text-[11.5px] font-medium capitalize transition-colors',
                  view === id ? 'bg-surface text-fg shadow-card' : 'text-faint hover:bg-surface hover:text-fg',
                )}
              >
                {id}
                {id === 'changes' && files.length > 0 ? ` ${files.length}` : ''}
              </button>
            ))}
          </div>
          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-1">
            {view === 'changes' ? (
              files.length === 0 ? (
                <p className="px-2 py-6 text-center text-[12px] text-faint">Working tree clean.</p>
              ) : (
                files.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => void openFile(file.path, file.staged)}
                    className="flex w-full items-center gap-2 rounded-tile px-2 py-1.5 text-left transition-colors hover:bg-surface"
                    title={STATUS_NAMES[file.status] ?? file.status}
                  >
                    <span className="w-4 shrink-0 text-center font-mono text-[11px] font-semibold text-faint">{file.status}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{file.path}</span>
                  </button>
                ))
              )
            ) : commits.length === 0 ? (
              <p className="px-2 py-6 text-center text-[12px] text-faint">No commits yet.</p>
            ) : (
              commits.map((commit) => (
                <button
                  key={commit.hash}
                  type="button"
                  onClick={() => void openCommit(commit)}
                  className="w-full rounded-tile px-2 py-1.5 text-left transition-colors hover:bg-surface"
                >
                  <span className="flex items-baseline gap-1.5">
                    <span className="shrink-0 font-mono text-[10.5px] text-faint">{commit.hash}</span>
                    <span className="min-w-0 flex-1 truncate text-[12px]">{commit.subject}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-faint">
                    {commit.author} · {commit.when}
                  </span>
                </button>
              ))
            )}
          </div>
        </>
      )}
    </div>
  )
}
