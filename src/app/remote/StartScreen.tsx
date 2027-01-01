import { Laptop } from 'lucide-react'

import { Mark } from '../components/Shell'
import { SignIn, useSignInOptions } from '../components/SignIn'
import { Button, Spinner } from '../components/ui'

/** The first start on a phone: an account, which needs no computer, or the person's computer. */
export function StartScreen({ onSignedIn, onComputer }: { onSignedIn: () => void; onComputer: () => void }) {
  const options = useSignInOptions()
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[400px] flex-col items-center justify-center bg-bg px-6 py-10 text-center">
      <Mark size={44} />
      <h1 className="mt-5 text-[26px] font-semibold tracking-[-0.025em]">Welcome to Sir Code</h1>
      <p className="mt-2 max-w-[320px] text-[14px] leading-relaxed text-muted">With an account it works without a computer, and your chats are the same on all your devices.</p>
      <div className="mt-8 flex min-h-11 w-full justify-center">{options ? <SignIn options={options} onDone={onSignedIn} /> : <Spinner />}</div>
      <p className="my-6 flex w-full max-w-[340px] items-center gap-3 text-[12px] text-faint before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">or</p>
      <Button variant={options && !options.open ? 'primary' : 'secondary'} className="h-12 w-full max-w-[340px] text-[15px]" onClick={onComputer}>
        <Laptop /> Connect to your computer
      </Button>
      <p className="mt-3 max-w-[340px] text-[12px] leading-relaxed text-faint">It works there, with your files and programs, while the computer is on. This needs no account.</p>
    </main>
  )
}
