// A site's favicon, shrunk to a square tile. Two icon services get a try each,
// then the host falls back to its initial on a colour picked from its name, so
// the same site keeps the same tile across the answer.

import { createContext, useContext, useState } from 'react'

import { cx } from '../lib/cx'

/** True around what came with an imported chat: its hosts are words of a file, and nobody is asked for them. */
export const LetterIcons = createContext(false)

type SiteIconProps = { host: string; size?: number; className?: string }

/** Hosts that never serve a favicon, so the tile is drawn straight away. */
function isIconless(host: string): boolean {
  const bare = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (!bare) return true
  if (bare === 'localhost' || bare === '::1') return true
  if (bare.includes(':')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare)
}

/** The host as the tile shows it: a leading `www.` is not part of the name. */
function bareHost(host: string): string {
  return host.replace(/^www\./i, '')
}

/** djb2 over the host, so the colour is stable but not in any obvious order. */
function paletteSlot(name: string): number {
  let hash = 5381
  for (let index = 0; index < name.length; index += 1) hash = (hash * 33 + name.charCodeAt(index)) >>> 0
  return hash % 8
}

export function SiteIcon({ host, size = 16, className }: SiteIconProps) {
  const name = bareHost(host)
  const letter = useContext(LetterIcons)
  const [state, setState] = useState({ host: name, attempt: 0 })
  // A reused icon must not carry over the previous host's failed attempts.
  const attempt = state.host === name ? state.attempt : 0

  if (letter || isIconless(host) || attempt >= 2) {
    const slot = paletteSlot(name) + 1
    return (
      <span
        aria-hidden="true"
        className={cx('grid shrink-0 place-items-center overflow-hidden rounded-[4px] text-[9px] font-bold leading-none', className)}
        style={{
          width: size,
          height: size,
          background: `var(--site-${slot}-bg)`,
          color: `var(--site-${slot}-fg)`,
          boxShadow: 'inset 0 0 0 1px var(--site-ring)',
        }}
      >
        {(name.slice(0, 1) || '?').toUpperCase()}
      </span>
    )
  }

  return (
    <img
      src={
        attempt === 0
          ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`
          : `https://icons.duckduckgo.com/ip3/${encodeURIComponent(host)}.ico`
      }
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className={cx('shrink-0 overflow-hidden rounded-[4px]', className)}
      style={{ width: size, height: size }}
      onError={() => setState({ host: name, attempt: attempt + 1 })}
    />
  )
}
