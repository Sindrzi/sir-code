import { useEffect, useRef, useState } from 'react'

import { desktop } from '../lib/desktop'

const MAX_OUTPUT = 200_000
const SHELLS = ['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh']

/** The sidebar terminal: a shell in the workspace, shared with the agent's tools. `command` runs each time its count grows. */
export function TerminalApp({ cwd, command: asked }: { cwd?: string; command?: { count: number; of: (shell: string) => string | null } } = {}) {
  const bridge = desktop()
  const terminal = bridge?.terminal
  const [session, setSession] = useState<{ id: string; shell: string; cwd: string } | null>(null)
  const [output, setOutput] = useState('')
  const [line, setLine] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [historyAt, setHistoryAt] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(terminal ? null : 'The terminal runs in the desktop app.')
  const sessionId = useRef<string | null>(null)
  const view = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!terminal) return
    let alive = true
    const off = terminal.onData(({ id, text }) => {
      if (sessionId.current === id) setOutput((current) => (current + text).slice(-MAX_OUTPUT))
    })
    terminal
      .open(undefined, cwd)
      .then(async (opened) => {
        if (!alive) {
          void terminal.close(opened.id)
          return
        }
        sessionId.current = opened.id
        setSession(opened)
        const snapshot = await terminal.snapshot(opened.id).catch(() => null)
        if (alive && snapshot) setOutput(snapshot.output.slice(-MAX_OUTPUT))
      })
      .catch((cause) => {
        if (alive) setError(cause instanceof Error ? cause.message : 'Could not open a terminal.')
      })
    return () => {
      alive = false
      off()
      const id = sessionId.current
      sessionId.current = null
      if (id) void terminal.close(id)
    }
    // The shell stays where it was opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminal])

  // Keep the newest line in sight, as a terminal does.
  useEffect(() => {
    const element = view.current
    if (element) element.scrollTop = element.scrollHeight
  }, [output])

  const print = (text: string) => setOutput((current) => `${current}${current && !current.endsWith('\n') ? '\n' : ''}${text}\n`)

  const run = async (typed: string) => {
    const command = typed.trim()
    if (!command || !session || !terminal) return
    setHistory((all) => [...all, command])
    setHistoryAt(null)
    if (command === 'clear' || command === 'cls') {
      setOutput('')
      return
    }
    if (/^terminal$/i.test(command)) {
      print(`Shells: ${SHELLS.join(', ')}. Type \`terminal <shell>\`.`)
      return
    }
    print(`$ ${command}`)
    try {
      const result = await terminal.write(session.id, typed)
      if (result.shell !== session.shell) setSession({ ...session, shell: result.shell })
    } catch (cause) {
      print(cause instanceof Error ? cause.message : 'Could not write to the terminal.')
    }
  }

  const ran = useRef(0)
  useEffect(() => {
    if (!asked || !session || ran.current === asked.count) return
    ran.current = asked.count
    const command = asked.of(session.shell)
    if (command) void run(command)
  })

  const navigateHistory = (step: -1 | 1) => {
    if (history.length === 0) return
    const next = historyAt === null ? (step < 0 ? history.length - 1 : null) : historyAt + step
    if (next === null || next < 0) {
      setHistoryAt(null)
      setLine('')
      return
    }
    if (next >= history.length) {
      setHistoryAt(null)
      setLine('')
      return
    }
    setHistoryAt(next)
    setLine(history[next])
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between gap-3 border-b border-line px-3">
        <span className="truncate font-mono text-[11px] text-faint">{session?.shell ?? 'terminal'}</span>
        <span className="truncate font-mono text-[10.5px] text-faint">{session?.cwd ?? ''}</span>
      </div>
      <div ref={view} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto bg-[#171614] px-3 py-2">
        <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[#e8e3d8]">
          {error ?? (output || (session ? 'Type a command. `terminal bash`, `terminal cmd`, `terminal powershell` switch the shell.' : 'Starting a shell…'))}
        </pre>
      </div>
      <form
        className="flex shrink-0 items-center gap-1.5 border-t border-line px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault()
          void run(line)
          setLine('')
        }}
      >
        <span className="shrink-0 font-mono text-[12px] text-faint">$</span>
        <input
          value={line}
          onChange={(event) => setLine(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              navigateHistory(-1)
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              navigateHistory(1)
            }
          }}
          aria-label="Terminal command"
          placeholder={session ? '' : 'Waiting for the shell…'}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={!session}
          className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-fg placeholder:text-faint disabled:opacity-60"
        />
      </form>
    </div>
  )
}
