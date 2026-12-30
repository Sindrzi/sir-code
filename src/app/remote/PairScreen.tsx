import { Laptop, ScanLine } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button, Input, Spinner } from '../components/ui'
import { platform } from '../lib/platform'
import type { Link } from './link'
import { pair, parsePairingLink } from './pairing'
import { writeComputer, type Saved } from './store'

/** A full page with one thing to do. */
export function Page({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-bg px-6 py-10">
      <div className="w-full max-w-[340px] text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-card bg-surface text-muted shadow-card [&_svg]:size-5">{icon}</div>
        <h1 className="mt-5 text-balance text-[22px] font-semibold tracking-[-0.02em]">{title}</h1>
        {children}
      </div>
    </main>
  )
}

/** What the computer calls this phone in its list. */
export function phoneName(agent: string): string {
  if (/iPhone/.test(agent)) return 'iPhone'
  if (/iPad/.test(agent)) return 'iPad'
  // "K" is what a browser says instead of the model.
  const model = /Android [^;)]*; ([^;)]+)/.exec(agent)?.[1].replace(/ Build\/.*/, '').trim()
  return model && model !== 'K' && model !== 'wv' ? model.slice(0, 60) : /Android/.test(agent) ? 'Android phone' : 'Phone'
}

type Step = { at: 'start' } | { at: 'link' } | { at: 'working' } | { at: 'digits'; digits: string }

const text = 'mt-2 text-[14px] leading-relaxed text-muted'
const wide = 'h-12 w-full text-[15px]'

export function PairScreen({ onPaired }: { onPaired: (saved: Saved, link: Link) => void }) {
  const [step, setStep] = useState<Step>({ at: 'start' })
  const [pasted, setPasted] = useState('')
  const [error, setError] = useState<string | null>(null)
  const work = useRef<AbortController | null>(null)
  useEffect(() => () => work.current?.abort(), [])
  const { scanCode } = platform()

  async function start(link: string, back: Step) {
    const mine = new AbortController()
    work.current = mine
    setError(null)
    try {
      const parsed = parsePairingLink(link)
      setStep({ at: 'working' })
      const paired = await pair(parsed, { name: phoneName(navigator.userAgent), signal: mine.signal, onDigits: (digits) => setStep({ at: 'digits', digits }) })
      // The link is a secret, used up now.
      setPasted('')
      try {
        await writeComputer(paired.saved)
      } catch {
        paired.link.close()
        throw new Error('This phone could not keep its key. Remove the phone on your computer and try again.')
      }
      if (mine.signal.aborted) return paired.link.close()
      onPaired(paired.saved, paired.link)
    } catch (problem) {
      if (mine.signal.aborted) return
      setError(problem instanceof Error ? problem.message : 'Something went wrong. Try again.')
      setStep(back)
    }
  }

  async function scan() {
    setError(null)
    try {
      const code = await scanCode?.()
      if (code) await start(code, { at: 'start' })
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The camera did not open. Paste the link instead.')
    }
  }

  function cancel() {
    work.current?.abort()
    setPasted('')
    setError(null)
    setStep({ at: 'start' })
  }

  const problem = error && (
    <p role="alert" className="mt-4 rounded-control bg-danger-soft px-3 py-2.5 text-left text-[13px] leading-relaxed text-danger">
      {error}
    </p>
  )

  if (step.at === 'working') {
    return (
      <Page icon={<Spinner />} title="Connecting">
        <p className={text}>Looking for your computer.</p>
        <Button className={`mt-7 ${wide}`} onClick={cancel}>
          Cancel
        </Button>
      </Page>
    )
  }
  if (step.at === 'digits') {
    return (
      <Page icon={<Laptop />} title="Check that your computer shows the same number">
        <p className="mt-6 font-mono text-[40px] font-semibold leading-none tracking-[0.08em] tabular-nums" aria-label={step.digits.replace(/ /g, '').split('').join(' ')}>
          {step.digits}
        </p>
        <p className="mt-6 text-[14px] leading-relaxed text-muted">If it does, choose Allow on the computer. If it does not, cancel.</p>
        <Button className={`mt-7 ${wide}`} onClick={cancel}>
          Cancel
        </Button>
      </Page>
    )
  }
  if (step.at === 'link') {
    return (
      <Page icon={<Laptop />} title="Paste the link">
        <p className={text}>Copy it from Settings → Phone on your computer. Treat it like a password.</p>
        <form
          className="mt-6"
          onSubmit={(event) => {
            event.preventDefault()
            void start(pasted, { at: 'link' })
          }}
        >
          <Input
            autoFocus
            value={pasted}
            onChange={(event) => setPasted(event.target.value)}
            placeholder="sircode://pair#…"
            aria-label="Pairing link"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="h-12 text-[16px]"
          />
          {problem}
          <Button type="submit" variant="primary" className={`mt-3 ${wide}`} disabled={!pasted.trim()}>
            Connect
          </Button>
        </form>
        <Button variant="ghost" className={`mt-2 ${wide}`} onClick={cancel}>
          Back
        </Button>
      </Page>
    )
  }
  return (
    <Page icon={<Laptop />} title="Connect to your computer">
      <p className={text}>Open Sir Code on your computer, go to Settings → Phone and choose Connect a phone.</p>
      {problem}
      <div className="mt-7 grid gap-2">
        {scanCode && (
          <Button variant="primary" className={wide} onClick={() => void scan()}>
            <ScanLine /> Scan
          </Button>
        )}
        <Button variant={scanCode ? 'secondary' : 'primary'} className={wide} onClick={() => (setError(null), setStep({ at: 'link' }))}>
          Paste the link
        </Button>
      </div>
    </Page>
  )
}
