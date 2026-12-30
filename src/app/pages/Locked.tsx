import { Lock } from 'lucide-react'

/** The server is there, but this page has no key to it. */
export function Locked() {
  return (
    <div className="grid min-h-dvh place-items-center p-6">
      <div className="max-w-md text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-card bg-surface shadow-card">
          <Lock className="size-5 text-muted" aria-hidden />
        </div>
        <h1 className="mt-4 text-[20px] font-semibold tracking-tight">Sir Code is locked</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">
          Open the desktop app, or use the link that <code className="rounded bg-surface-2 px-1 py-0.5 text-[13px]">bun run dev</code> printed in its terminal.
        </p>
      </div>
    </div>
  )
}
