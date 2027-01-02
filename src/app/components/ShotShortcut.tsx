import { useEffect, useRef, useState } from 'react'

import { shortcutKeys, shortcutOf } from '../../shared/accelerator'
import { SHOT_LABEL } from '../../shared/shortcuts'
import { cx } from '../lib/cx'
import { desktop, type ShotState } from '../lib/desktop'
import { isMac } from '../lib/moveToBackground'
import { useToast } from './ui'

const quiet = 'rounded-tile px-2 py-1 text-[12px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink'

/** The screenshot shortcut in Settings, Shortcuts: click it and press another one. */
export function ShotShortcut() {
  const toast = useToast()
  const [state, setState] = useState<ShotState | null>(null)
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState('')
  const field = useRef<HTMLButtonElement>(null)
  const bridge = desktop()?.shot
  const mac = isMac()
  const shown = (shortcut: string) => shortcutKeys(shortcut, mac).join(' + ')

  useEffect(() => {
    void desktop()?.shot?.get().then(setState)
  }, [])

  const save = async (shortcut: string | null) => {
    setRecording(false)
    setProblem('')
    try {
      const next = await bridge?.save(shortcut)
      if (!next) return
      setState(next)
      if (next.refused) setProblem(`${shown(next.refused)} is taken by another program. Choose another one.`)
    } catch {
      toast('This could not be saved.', 'danger')
    }
  }
  const latest = useRef(save)
  latest.current = save

  useEffect(() => {
    if (!recording) return
    const shot = desktop()?.shot
    shot?.recording(true)
    const stop = () => setRecording(false)
    const onKey = (event: KeyboardEvent) => {
      // Windows tells of Print Screen only when it is let go.
      if (event.type === 'keyup' && event.key !== 'PrintScreen') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) return
      if (event.key === 'Escape') return stop()
      const found = shortcutOf(event, isMac())
      if (!found) return
      if ('problem' in found) setProblem(found.problem)
      else void latest.current(found.shortcut)
    }
    const onPointer = (event: PointerEvent) => {
      if (!field.current?.contains(event.target as Node)) stop()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('blur', stop)
    // The present shortcut never arrives as a key: the system takes it.
    const forget = shot?.onPressed(stop)
    return () => {
      shot?.recording(false)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('blur', stop)
      forget?.()
    }
  }, [recording])

  if (!state) return null
  const note = problem || (state.taken && state.shortcut ? `${shown(state.shortcut)} is taken by another program, so it does nothing. Choose another one.` : '')
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-[13.5px] font-medium">{SHOT_LABEL}</p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-faint">Captures only that application window and adds it to the composer. Click the shortcut to change it.</p>
        {state.wayland && (
          <p className="mt-0.5 text-[12px] leading-relaxed text-faint">
            Your desktop (Wayland) may ask you to allow it, or to choose the window. If the shortcut does nothing, add one in the settings of your desktop that starts Sir Code with <code className="font-mono">--screenshot</code>.
          </p>
        )}
        <p role="status" className={cx('text-[12px] leading-relaxed text-danger', note && 'mt-1')}>{note}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {!recording && state.shortcut !== state.standard && <button type="button" className={quiet} onClick={() => void save('default')}>Reset</button>}
        {!recording && state.shortcut !== null && <button type="button" className={quiet} onClick={() => void save(null)}>Turn off</button>}
        <button
          ref={field}
          type="button"
          aria-label={recording ? 'Press the new shortcut, Esc to cancel' : `Change the shortcut, now ${state.shortcut ? shown(state.shortcut) : 'off'}`}
          onClick={() => {
            setProblem('')
            setRecording(true)
          }}
          className={cx('rounded-[6px] border bg-surface-2 px-2 py-1 font-mono text-[11.5px] transition-colors', recording ? 'border-accent text-ink' : 'border-line text-muted hover:border-line-strong hover:text-ink')}
        >
          {recording ? 'Press keys, Esc cancels' : state.shortcut ? shown(state.shortcut) : 'Off'}
        </button>
      </div>
    </li>
  )
}
