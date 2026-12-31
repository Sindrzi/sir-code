import { Copy, Minus, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { cx } from '../lib/cx'
import { desktop, type AppMenu, type WindowState } from '../lib/desktop'
import { hasWindowBar } from '../lib/windowBar'
import { Logo } from './Shell'

/** The window's own bar, in the colours of the app: logo, menu, a place to drag, and the window's buttons. */
export function WindowBar() {
  const bridge = desktop()?.window
  const mac = desktop()?.platform === 'darwin'
  const [state, setState] = useState<WindowState>({ maximized: false, full: false, focused: true })
  useEffect(() => {
    if (!bridge) return
    void bridge.state().then((now) => now && setState(now))
    return bridge.onState(setState)
  }, [bridge])
  if (!bridge || !hasWindowBar()) return null
  const large = state.maximized || state.full
  return (
    <header className={cx('window-bar', mac && !state.full && 'pl-[84px]')} data-away={!state.focused || undefined}>
      <Logo size={22} className="window-bar-item ml-3 text-[13.5px]" />
      {!mac && <Menus />}
      <span className="flex-1" />
      {!mac && (
        <div className="window-bar-item flex h-full">
          <WindowButton label="Minimize" onClick={() => void bridge.do('minimize')}>
            <Minus />
          </WindowButton>
          <WindowButton label={large ? 'Restore' : 'Maximize'} onClick={() => void bridge.do('maximize')}>
            {large ? <Copy className="-scale-x-100" /> : <Square className="!size-[13px]" />}
          </WindowButton>
          <WindowButton label="Close" close onClick={() => void bridge.do('close')}>
            <X />
          </WindowButton>
        </div>
      )}
    </header>
  )
}

function WindowButton({ label, close, onClick, children }: { label: string; close?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      title={label}
      // A click here is about the window: what is being typed keeps the focus.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cx(
        'grid h-full w-[46px] place-items-center text-muted transition-colors duration-100 [&_svg]:size-4 [&_svg]:stroke-[1.6]',
        close ? 'hover:bg-danger-solid hover:text-white active:bg-danger-solid-hover' : 'hover:bg-raised/70 hover:text-fg active:bg-raised',
      )}
    >
      {children}
    </button>
  )
}

function Menus() {
  const bridge = desktop()?.window
  const [menus, setMenus] = useState<AppMenu[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const nav = useRef<HTMLElement>(null)
  // Cut, copy and paste are about the place the person was in before the menu.
  const before = useRef<HTMLElement | null>(null)
  const refresh = () => void bridge?.menu().then(setMenus)
  useEffect(refresh, [bridge])

  const show = (index: number) => {
    if (open === null) {
      before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      refresh()
    }
    setOpen(index)
  }
  const close = () => {
    setOpen(null)
    before.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (open === null) return
    const away = (event: Event) => {
      if (!(event.target instanceof Node && nav.current?.contains(event.target))) setOpen(null)
    }
    const leave = () => setOpen(null)
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('blur', leave)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('blur', leave)
    }
  }, [open])

  const onKey = (event: React.KeyboardEvent) => {
    if (open === null) return
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    const side = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    if (event.key === 'Escape') close()
    else if (side) {
      const next = (open + side + menus.length) % menus.length
      setOpen(next)
      nav.current?.querySelectorAll<HTMLElement>('[data-menu]')[next]?.focus()
    } else if (step) {
      const items = [...(nav.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? [])]
      const at = items.indexOf(document.activeElement as HTMLElement)
      items[at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length]?.focus()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <nav ref={nav} aria-label="App menu" onKeyDown={onKey} className="window-bar-item ml-3 flex items-center">
      {menus.map((menu, index) => (
        <div key={menu.label} className="relative">
          <button
            type="button"
            data-menu
            aria-haspopup="menu"
            aria-expanded={open === index}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => (open === index ? close() : show(index))}
            onPointerEnter={() => open !== null && setOpen(index)}
            className={cx(
              'h-7 rounded-control px-2.5 text-[12.5px] text-muted transition-colors duration-100 hover:bg-raised/70 hover:text-fg',
              open === index && 'bg-raised/70 text-fg',
            )}
          >
            {menu.label}
          </button>
          {open === index && (
            <div role="menu" aria-label={menu.label} className="absolute left-0 top-full mt-1.5 min-w-[230px] rounded-[13px] border border-line bg-surface p-1.5 shadow-dialog">
              {menu.items.map((item, at) =>
                'separator' in item ? (
                  <div key={at} role="separator" className="mx-2 my-1.5 border-t border-line/70" />
                ) : (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    disabled={!item.enabled}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      close()
                      void bridge?.runMenu(item.id)
                    }}
                    className="flex h-8 w-full items-center gap-6 whitespace-nowrap rounded-control px-2.5 text-left text-[13px] text-fg hover:bg-surface-2 disabled:text-faint disabled:hover:bg-transparent"
                  >
                    <span className="flex-1">{item.label}</span>
                    {item.keys && <span className="text-[11.5px] text-faint">{item.keys}</span>}
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </nav>
  )
}
