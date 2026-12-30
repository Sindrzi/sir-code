import { Smartphone, Trash2 } from 'lucide-react'
import qrcode from 'qrcode-generator'
import { useEffect, useMemo, useRef, useState } from 'react'

import { cx } from '../lib/cx'
import { desktop, type PhoneOptions, type PhoneStatus } from '../lib/desktop'
import { dayGroup, timeOfDay } from '../lib/format'
import { SettingsIntro } from './SettingsIntro'
import { Button, ConfirmDialog, Input, useToast } from './ui'

const WAYS: { id: PhoneOptions['way']; name: string; description: string }[] = [
  { id: 'network', name: 'On the same network', description: 'The same Wi-Fi, or Tailscale on both devices. Needs no account.' },
  { id: 'relay', name: 'From anywhere, through a relay', description: 'A small server on your own Cloudflare account passes the encrypted messages on. relay/README.md says how to set it up.' },
]

const ENDED: Partial<Record<NonNullable<PhoneStatus['ended']>, string>> = {
  expired: 'The code ran out before a phone was allowed. Show a new one.',
  left: 'The phone disconnected before it was allowed. Show a new code.',
}

const lastUse = (at: number) => {
  const day = dayGroup(at)
  const date = day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${date}, ${timeOfDay(at)}`
}

/** Electron puts the name of its channel before what went wrong. */
const reason = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : 'That did not work.')

/** Connecting a phone to this computer, and what connected phones may do. */
export function PhoneSettings() {
  const toast = useToast()
  const [status, setStatus] = useState<PhoneStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [relay, setRelay] = useState<string | null>(null)
  const [removing, setRemoving] = useState<PhoneStatus['devices'][number] | null>(null)

  const act = async (action: () => Promise<PhoneStatus>) => {
    setBusy(true)
    try {
      setStatus(await action())
      return true
    } catch (error) {
      toast(reason(error), 'danger')
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    const phone = desktop()?.phone
    if (!phone) return
    phone.get().then(setStatus, (error) => toast(reason(error), 'danger'))
    return phone.onChange(setStatus)
  }, [toast])

  const phone = desktop()?.phone
  if (!phone || !status) return null
  const { enabled, options, state, pairing, devices } = status
  const change = (changes: Partial<PhoneOptions>) => act(() => phone.setOptions(changes))
  const typedRelay = relay ?? options.relay

  return (
    <section>
      <SettingsIntro
        Icon={Smartphone}
        title="Phone"
        description="Use the same chats from your phone. The work, your files and your keys stay on this computer, and everything between the two is encrypted."
      />

      <div className="mt-3 rounded-card bg-surface shadow-card">
        <Row name="Phone connection" description={stateLine(status)} danger={enabled && Boolean(status.error)}>
          <Switch label="Phone connection" on={enabled} disabled={busy} onChange={(on) => void act(() => (on ? phone.enable() : phone.disable()))} />
        </Row>
      </div>

      <div role="radiogroup" aria-label="How the phone connects" className="mt-4 space-y-2">
        {WAYS.map((way) => {
          const selected = options.way === way.id
          return (
            <div key={way.id} className={cx('rounded-card bg-surface shadow-card', selected && 'ring-1 ring-line-strong')}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy}
                onClick={() => !selected && void change({ way: way.id })}
                className="flex w-full items-start gap-3 rounded-card px-4 py-3 text-left"
              >
                <span className={cx('round mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border', selected ? 'border-fg' : 'border-line-strong')}>
                  {selected && <span className="round size-2 rounded-full bg-fg" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium">{way.name}</span>
                  <span className="mt-0.5 block text-[12px] leading-relaxed text-faint">{way.description}</span>
                </span>
              </button>
              {selected && way.id === 'network' && <Network status={status} busy={busy} onAddress={(address) => void change({ address })} />}
              {selected && way.id === 'relay' && <ComputerId id={status.computerId} />}
              {selected && way.id === 'relay' && (
                <form
                  className="flex flex-wrap gap-2 px-4 pb-4 pl-11"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void change({ relay: typedRelay }).then((saved) => saved && setRelay(null))
                  }}
                >
                  <Input
                    aria-label="Address of the relay"
                    placeholder="wss://sir-code-relay.example.workers.dev"
                    spellCheck={false}
                    value={typedRelay}
                    onChange={(event) => setRelay(event.target.value)}
                    className="max-w-[380px] flex-1"
                  />
                  <Button type="submit" disabled={busy || typedRelay.trim() === options.relay}>
                    Save
                  </Button>
                </form>
              )}
            </div>
          )
        })}
      </div>
      {devices.length > 0 && <p className="mt-2 text-[11.5px] text-faint">A phone remembers the address it was connected with. After a change here, connect it again.</p>}

      <div className="mt-8">
        <SettingsIntro
          title="Your phones"
          description={devices.length ? 'Removing a phone cuts it off at once.' : 'No phone is connected yet.'}
          action={
            <Button variant="primary" disabled={busy || state !== 'online' || Boolean(pairing)} onClick={() => void act(() => phone.pair())}>
              Connect a phone
            </Button>
          }
        />
        {pairing &&
          (pairing.phone ? (
            <Question phone={pairing.phone} busy={busy} onAnswer={(accept) => void act(() => phone.confirm(accept))} />
          ) : (
            <Code text={pairing.text ?? ''} expires={pairing.expires} onCancel={() => void act(() => phone.confirm(false))} />
          ))}
        {!pairing && status.ended && ENDED[status.ended] && (
          <p role="status" className="mt-3 text-[12.5px] text-muted">
            {ENDED[status.ended]}
          </p>
        )}
        {devices.length > 0 && (
          <ul className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
            {devices.map((device) => (
              <li key={device.id} className="flex items-center gap-3 px-4 py-3">
                <Smartphone className="size-4 shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium">{device.name}</p>
                  <p className="mt-0.5 text-[12px] text-faint">{device.online ? 'Connected now' : `Last used ${lastUse(device.lastSeen)}`}</p>
                </div>
                <Button size="sm" onClick={() => setRemoving(device)}>
                  <Trash2 />
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-8">
        <SettingsIntro title="What a phone may do" description="Through the agent, a phone you allow can do what you can do here. Settings with keys, sign-ins, MCP servers and skills open only on the computer. Your own tools can be used, not made or changed." />
        <div className="mt-3 divide-y divide-line rounded-card bg-surface shadow-card">
          <Row name="Run commands typed with “!”" description="A command typed on the phone runs on this computer right away, without asking.">
            <Switch label="Run commands typed with “!”" on={options.allowShell} disabled={busy} onChange={(allowShell) => void change({ allowShell })} />
          </Row>
          <Row name="Never use Guarded or Auto mode from the phone" description="When the phone starts a reply in either, or approves a plan into it, the agent asks before each risky tool instead.">
            <Switch label="Never use Auto mode from the phone" on={options.neverAuto} disabled={busy} onChange={(neverAuto) => void change({ neverAuto })} />
          </Row>
        </div>
      </div>

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) void act(() => phone.remove(removing.id)).then(() => setRemoving(null))
        }}
        title={`Remove “${removing?.name ?? ''}”?`}
        description="It is cut off at once. To use it again, connect it with a new code."
        confirmLabel="Remove"
        loading={busy}
      />
    </section>
  )
}

function stateLine({ enabled, state, error }: PhoneStatus) {
  if (!enabled) return 'Off. No phone can connect.'
  if (error) return error
  return state === 'online' ? 'On. Phones you allowed can connect while Sir Code is open.' : 'Connecting…'
}

function Row({ name, description, danger, children }: { name: string; description: string; danger?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium">{name}</p>
        <p className={cx('mt-0.5 text-[12px] leading-relaxed', danger ? 'text-danger' : 'text-faint')}>{description}</p>
      </div>
      {children}
    </div>
  )
}

function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cx('relative h-5 w-9 shrink-0 rounded-full transition-colors', on ? 'bg-fg' : 'bg-surface-2 ring-1 ring-line-strong')}
    >
      <span className={cx('absolute top-0.5 size-4 rounded-full bg-bg shadow-sm transition-[left]', on ? 'left-[18px]' : 'left-0.5')} />
    </button>
  )
}

/** What opening a port means, and which address the phone will use. */
function Network({ status, busy, onAddress }: { status: PhoneStatus; busy: boolean; onAddress: (address: string) => void }) {
  const { addresses, options } = status
  const chosen = addresses.find((entry) => entry.address === options.address) ?? addresses[0]
  return (
    <div className="px-4 pb-4 pl-11 text-[12px] leading-relaxed text-muted">
      <p>
        While this is on, Sir Code opens port 4320, so other devices on this network can reach it. Only a phone you allowed gets any further. Windows may ask about the firewall:
        allow it on private networks.
      </p>
      {addresses.length === 0 && <p className="mt-2 text-danger">This computer is not on a network right now.</p>}
      {addresses.length > 0 && <p className="mt-3 font-medium text-fg">Address for the phone</p>}
      {addresses.map(({ address, name }) => (
        <label key={address} className="mt-1.5 flex w-fit cursor-pointer items-center gap-2">
          <input type="radio" name="phone-address" checked={address === chosen.address} disabled={busy} onChange={() => onAddress(address)} className="accent-fg" />
          <span className="font-mono text-fg">{address}</span>
          <span className="text-faint">{name}</span>
        </label>
      ))}
    </div>
  )
}

/** A relay on the internet serves only the computers it was told about. */
function ComputerId({ id }: { id: string | null }) {
  const toast = useToast()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id ?? '')
      toast('Id copied')
    } catch {
      toast('The id could not be copied.', 'danger')
    }
  }
  return (
    <div className="px-4 pb-3 pl-11 text-[12px] leading-relaxed text-muted">
      <p>Before you deploy the relay, put this computer's id between the quotes of COMPUTERS in relay/wrangler.jsonc.</p>
      {id ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="break-all font-mono text-fg">{id}</code>
          <Button size="sm" onClick={() => void copy()}>
            Copy the id
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-faint">Turn the phone connection on to see the id.</p>
      )}
    </div>
  )
}

/** Brings a box that has just appeared into view, whole. */
function useInView() {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // The braces matter: newer browsers return a promise here, which React would call.
    box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [])
  return box
}

function Code({ text, expires, onCancel }: { text: string; expires: number; onCancel: () => void }) {
  const toast = useToast()
  const box = useInView()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.ceil((expires - now) / 1_000))
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      toast('Link copied. It works once.')
    } catch {
      toast('The link could not be copied.', 'danger')
    }
  }
  return (
    <div ref={box} className="mt-3 scroll-my-4 flex flex-wrap items-center gap-6 rounded-card bg-surface p-5 shadow-card">
      <QrCode text={text} />
      <div className="min-w-40 flex-1">
        <p className="text-[13.5px] font-medium">Scan this with Sir Code on your phone</p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">The code works once. Do not show it to anyone else.</p>
        <p className="mt-3 text-[12.5px] tabular-nums text-faint" role="timer">
          Valid for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
        </p>
        <div className="mt-4 flex gap-2">
          <Button size="sm" onClick={() => void copy()}>
            Copy the link
          </Button>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Dark on white in both themes: that is what cameras read. */
function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const code = qrcode(0, 'L')
    code.addData(text)
    code.make()
    const count = code.getModuleCount()
    let drawn = ''
    for (let row = 0; row < count; row++) for (let column = 0; column < count; column++) if (code.isDark(row, column)) drawn += `M${column} ${row}h1v1h-1z`
    return { size: count, path: drawn }
  }, [text])
  return (
    <svg role="img" aria-label="Pairing code" viewBox={`-4 -4 ${size + 8} ${size + 8}`} shapeRendering="crispEdges" className="size-60 shrink-0 rounded-tile bg-white">
      <path d={path} fill="#000" />
    </svg>
  )
}

function Question({ phone, busy, onAnswer }: { phone: { name: string; digits: string }; busy: boolean; onAnswer: (accept: boolean) => void }) {
  const box = useInView()
  return (
    <div ref={box} role="alertdialog" aria-label={`Allow ${phone.name}?`} className="mt-3 scroll-my-4 rounded-card bg-surface p-5 shadow-card ring-1 ring-line-strong">
      <p className="text-[15px] font-medium">Allow “{phone.name}”?</p>
      <p className="mt-1 text-[12.5px] leading-relaxed text-muted">Allow it only if the phone in your hand shows the same number.</p>
      <p className="mt-4 text-[32px] font-semibold leading-none tracking-[0.06em] tabular-nums">{phone.digits}</p>
      <div className="mt-5 flex gap-2">
        <Button variant="primary" disabled={busy} onClick={() => onAnswer(true)}>
          Allow
        </Button>
        <Button disabled={busy} onClick={() => onAnswer(false)}>
          Refuse
        </Button>
      </div>
    </div>
  )
}
