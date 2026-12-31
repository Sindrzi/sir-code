import hljs from 'highlight.js/lib/common'
import { Copy, Play, Save, SquareTerminal, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { parentOf } from '../lib/chatTabs'
import { cx } from '../lib/cx'
import { desktop, formatSize, type FileView } from '../lib/desktop'
import { runCommand } from '../lib/runFile'
import { TerminalApp } from './TerminalApp'
import { languageFor } from './ToolCallCard'

type TextView = Extract<FileView, { text: string }>

/** What was typed and not saved, by file: it outlives the tab that shows it. */
const drafts = new Map<string, { text: string; version?: string }>()

/** Longer texts are edited without colours and line numbers. */
const MOST_COLOURED = 200_000
const LINE = 17
const LETTERS = 'm-0 whitespace-pre font-mono text-[11.5px] leading-[17px] [tab-size:4]'

function Tool({ label, icon, onClick, disabled, strong }: { label: string; icon: ReactNode; onClick: () => void; disabled?: boolean; strong?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cx(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-1.5 text-[11px] transition-colors disabled:opacity-35 [&_svg]:size-3',
        strong ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-surface-2 hover:text-fg',
      )}
    >
      {icon}
      {label}
    </button>
  )
}

/** A text file: read, edited, copied, saved and, for code, run in a console below it. */
export function FileEditor({ file, view, line, shown, onSaved }: { file: string; view: TextView; line?: number; /** Grows when the line is asked for again. */ shown?: number; /** Reads the file again. */ onSaved: () => void }) {
  const files = desktop()?.files
  const [saved, setSaved] = useState({ text: view.text, version: view.version })
  const [text, setText] = useState(() => (view.locked ? view.text : (drafts.get(file)?.text ?? view.text)))
  const [state, setState] = useState<'idle' | 'saving' | 'conflict'>('idle')
  const [problem, setProblem] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [console_, setConsole] = useState<{ open: boolean; run: number }>({ open: false, run: 0 })
  const area = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // The text the editor would give back: it knows only \n.
  const original = useMemo(() => saved.text.replace(/\r\n?/g, '\n'), [saved.text])
  const current = useMemo(() => text.replace(/\r\n?/g, '\n'), [text])
  const changed = current !== original

  // The file was read again: a text without changes follows it.
  useEffect(() => {
    const draft = drafts.get(file)
    setText(view.locked || !draft ? view.text : draft.text)
    // A draft is saved over the version it was typed on, so a change in between is noticed.
    setSaved({ text: view.text, version: draft && !view.locked ? draft.version : view.version })
    setState('idle')
  }, [file, view])

  const type = (next: string) => {
    setText(next)
    if (next === original) drafts.delete(file)
    else drafts.set(file, { text: next, version: saved.version })
  }

  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (!files || view.locked) return false
      setState('saving')
      setProblem(null)
      try {
        const result = await files.save(file, { text: current, version: saved.version, bom: view.bom, crlf: view.crlf, force })
        if (result.conflict) {
          setState('conflict')
          return false
        }
        // Typed on while it was saved: that stays a draft, on the new version.
        const now = drafts.get(file)
        if (now && now.text !== current) drafts.set(file, { text: now.text, version: result.version })
        else drafts.delete(file)
        setSaved({ text: current, version: result.version })
        setState('idle')
        onSaved()
        return true
      } catch (cause) {
        setState('idle')
        setProblem(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '') : 'Could not save this file.')
        return false
      }
    },
    [files, file, current, saved.version, view, onSaved],
  )

  const discard = () => {
    drafts.delete(file)
    setText(saved.text)
    setProblem(null)
  }
  /** Drops what was typed for what is on the disk now. */
  const load = () => {
    drafts.delete(file)
    onSaved()
  }

  const copy = async () => {
    await navigator.clipboard.writeText(current).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1_200)
  }

  const windows = desktop()?.platform === 'win32'
  const runs = Boolean(runCommand(file, '', windows))
  const run = async () => {
    if (changed && !(await save())) return
    setConsole((old) => ({ open: true, run: old.run + 1 }))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      event.stopPropagation()
      if (changed) void save()
    } else if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !view.locked) {
      event.preventDefault()
      // Keeps the editor's own undo, unlike setting the text.
      document.execCommand('insertText', false, /\n\t/.test(current) ? '\t' : '  ')
    }
  }

  const coloured = current.length <= MOST_COLOURED
  const html = useMemo(() => {
    const language = coloured ? languageFor(file) : null
    return language ? hljs.highlight(current, { language, ignoreIllegals: true }).value : null
  }, [current, file, coloured])
  const lines = useMemo(() => (coloured ? current.split('\n').length : 0), [current, coloured])

  useLayoutEffect(() => {
    if (!line || !area.current) return
    const start = original.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0)
    const end = original.indexOf('\n', start)
    area.current.focus({ preventScroll: true })
    area.current.setSelectionRange(start, end < 0 ? original.length : end)
    const view = coloured ? scroller.current : area.current
    if (view) view.scrollTop = Math.max(0, (line - 1) * LINE - view.clientHeight / 3)
    // Only when a line is asked for, not on each change of the text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line, file, shown])

  const field = (className: string) => (
    <textarea
      ref={area}
      value={text}
      onChange={(event) => type(event.target.value)}
      onKeyDown={onKeyDown}
      readOnly={Boolean(view.locked)}
      aria-label={`Text of ${file}`}
      wrap="off"
      spellCheck={false}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      className={cx(LETTERS, 'resize-none border-0 bg-transparent caret-[#e8e3d8] outline-none selection:bg-white/20', className)}
    />
  )

  return (
    <div className="flex h-full min-h-0 w-full flex-col text-left">
      <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-line bg-bg px-1.5">
        {runs && <Tool label="Run" icon={<Play />} onClick={() => void run()} disabled={state === 'saving'} />}
        <Tool label="Console" icon={<SquareTerminal />} onClick={() => setConsole((old) => ({ open: !old.open, run: 0 }))} />
        <span className="min-w-0 flex-1 truncate px-1 text-right text-[10.5px] text-faint">{view.locked ?? (state === 'saving' ? 'Saving…' : changed ? 'Not saved' : '')}</span>
        <Tool label={copied ? 'Copied' : 'Copy'} icon={<Copy />} onClick={() => void copy()} />
        {!view.locked && (
          <>
            {changed && <Tool label="Discard" icon={<Undo2 />} onClick={discard} />}
            <Tool label="Save" icon={<Save />} onClick={() => void save()} disabled={!changed || state === 'saving'} strong={changed} />
          </>
        )}
      </div>
      {state === 'conflict' && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-surface-2 px-2 py-1 text-[11.5px]">
          <span className="min-w-0 flex-1">This file changed on the disk since you opened it.</span>
          <Tool label="Load the new one" icon={<Undo2 />} onClick={load} />
          <Tool label="Save mine" icon={<Save />} onClick={() => void save(true)} />
        </div>
      )}
      {problem && (
        <p role="alert" className="shrink-0 border-b border-line px-2 py-1 text-[11.5px] text-danger">
          {problem}
        </p>
      )}
      <div ref={scroller} className="scrollbar-thin min-h-0 flex-1 overflow-auto bg-[#171614]">
        {coloured ? (
          <div className="flex min-h-full w-max min-w-full">
            <pre aria-hidden className={cx(LETTERS, 'sticky left-0 z-10 shrink-0 select-none bg-[#171614] py-2 pl-2 pr-2 text-right text-[#6f6a5f]')}>
              {Array.from({ length: lines }, (_, at) => at + 1).join('\n')}
            </pre>
            <div className="relative min-w-0 flex-1">
              {html === null ? (
                <pre aria-hidden className={cx(LETTERS, 'py-2 pl-1 pr-4 text-[#e8e3d8]')}>{`${current}\n`}</pre>
              ) : (
                // highlight.js escapes the text it colours.
                <pre aria-hidden className={cx(LETTERS, 'py-2 pl-1 pr-4 text-[#e8e3d8]')} dangerouslySetInnerHTML={{ __html: `${html}\n` }} />
              )}
              {field('absolute inset-0 h-full w-full overflow-hidden py-2 pl-1 pr-4 text-transparent')}
            </div>
          </div>
        ) : (
          field('block h-full w-full overflow-auto px-3 py-2 text-[#e8e3d8]')
        )}
      </div>
      {view.truncated && <p className="shrink-0 border-t border-line bg-bg px-2 py-1 text-[10.5px] text-faint">The first 300 KB of {formatSize(view.size)}.</p>}
      {console_.open && (
        <div className="flex h-[45%] min-h-36 shrink-0 flex-col border-t border-line bg-bg">
          <TerminalApp cwd={parentOf(file)} command={console_.run ? { count: console_.run, of: (shell) => runCommand(file, shell, windows) } : undefined} />
        </div>
      )}
    </div>
  )
}
